package core

import (
	"cmp"
	"fmt"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/vehicles"
)

const (
	lastConsumptionValues = 10
	priceTrendFills       = 24
	nextVehicleTasks      = 5
)

// vehicleStats is a vehicle in numbers, for a year or for all time: how far it was driven, what it cost and per distance
// unit, how much it uses (the full-to-full stretches closed in the period) and what the fuel cost per unit, the tires it
// runs on and its next tasks. An asset that is no vehicle has no statistics (404).
func vehicleStats(c *app.Ctx, assetID string, year *int64) (out contract.VehicleStats, err error) {
	if err := assertVehicleForRead(c, assetID); err != nil {
		return out, err
	}
	h, err := GetHousehold(c)
	if err != nil {
		return out, err
	}
	readings, err := db.Query[vehicles.Reading](c.DB, "SELECT date, value FROM odometer_readings WHERE asset_id = ? ORDER BY date, rowid", assetID)
	if err != nil {
		return out, err
	}
	out = contract.VehicleStats{AssetID: assetID, Year: year, DistanceByMonth: []contract.VehicleStatsDistanceByMonth{}}
	// The entries of the vehicle, in the year asked for.
	scope, args := "e.asset_id = ?", []any{assetID}
	if year != nil {
		out.From, out.To = ptr(fmt.Sprintf("%04d-01-01", *year)), ptr(fmt.Sprintf("%04d-12-31", *year))
		scope, args = scope+" AND e.date >= ? AND e.date <= ?", append(args, *out.From, *out.To)
	} else if len(readings) > 0 {
		out.From, out.To = &readings[0].Date, &readings[len(readings)-1].Date
	}
	inPeriod := func(date string) bool {
		return (out.From == nil || date >= *out.From) && (out.To == nil || date <= *out.To)
	}

	distance := 0.0
	if out.From != nil && out.To != nil {
		distance = vehicles.DistanceBetween(readings, *out.From, *out.To)
		months := vehicles.MonthsBetween((*out.From)[:7], (*out.To)[:7])
		for _, m := range vehicles.DistanceByMonth(readings, months) {
			out.DistanceByMonth = append(out.DistanceByMonth, contract.VehicleStatsDistanceByMonth{Month: m.Month, Distance: vehicles.Round1(m.Distance)})
		}
	}
	out.Distance = vehicles.Round1(distance)
	if out.Costs, err = vehicleCosts(c, h.Currency, scope, args); err != nil {
		return out, err
	}
	if distance > 0 {
		out.CostPerDistanceMinor = ptr(float64(out.Costs.TotalMinor) / distance)
	}

	stretches, err := fuelStretchesOf(c, assetID, h.Currency)
	if err != nil {
		return out, err
	}
	out.Consumption = consumptionByUnit(slices.DeleteFunc(stretches, func(s vehicles.Stretch) bool { return !inPeriod(s.Date) }))

	fills, err := db.List[row.FuelLog](c.DB, "WHERE asset_id = ? AND currency = ? ORDER BY date, odometer, rowid", assetID, h.Currency)
	if err != nil {
		return out, err
	}
	out.PriceTrend = []contract.VehicleStatsPriceTrend{}
	for _, f := range fills {
		if price := vehicles.PricePerUnit(&f.AmountMinor, f.Quantity); price != nil && inPeriod(f.Date) {
			out.PriceTrend = append(out.PriceTrend, contract.VehicleStatsPriceTrend{FillID: f.ID, Date: f.Date, Unit: f.Unit, PricePerUnitMinor: *price})
		}
	}
	out.PriceTrend = out.PriceTrend[max(0, len(out.PriceTrend)-priceTrendFills):]

	if out.OdometerUnit, err = odometerUnitOf(c, assetID); err != nil {
		return out, err
	}
	if out.TireSet, err = mountedTireSet(c, assetID); err != nil {
		return out, err
	}
	upcoming, err := upcomingTasks(c, &assetID)
	if err != nil {
		return out, err
	}
	u := upcoming.Upcoming
	next := slices.Concat([]contract.DashboardTask{}, u.Overdue, u.Today, u.ThisWeek, u.Later, u.SignalBased)
	out.NextTasks = next[:min(len(next), nextVehicleTasks)]
	return out, nil
}

// vehicleCosts is what the cost entries that count as an expense come to in the household currency, by category. An
// entry in another currency counts by the conversion frozen with it, one of a group book (people outside the household)
// by what the household's members bear of it.
func vehicleCosts(c *app.Ctx, currency, scope string, args []any) (out contract.VehicleStatsCosts, err error) {
	out = contract.VehicleStatsCosts{Currency: currency, ByCategory: []contract.VehicleStatsCostsByCategory{}}
	groups, err := groupBookIDs(c)
	if err != nil {
		return out, err
	}
	shared, err := groupBookSpend(c, currency, scope, args...)
	if err != nil {
		return out, err
	}
	type entry struct {
		BookID, Category string
		CountsAsExpense  bool
		AmountMinor      *int64
	}
	entries, err := db.Query[entry](c.DB, `SELECT e.book_id, e.category, e.counts_as_expense,
		CASE WHEN e.currency = ? THEN e.amount_minor WHEN e.base_currency = ? THEN e.base_amount_minor END
		FROM cost_entries e WHERE `+scope, append([]any{currency, currency}, args...)...)
	if err != nil {
		return out, err
	}

	categories := map[string]*contract.VehicleStatsCostsByCategory{}
	count := func(category string, amount int64) {
		out.TotalMinor += amount
		out.Count++
		t := categories[category]
		if t == nil {
			t = &contract.VehicleStatsCostsByCategory{Category: category}
			categories[category] = t
		}
		t.TotalMinor += amount
		t.Count++
	}
	for _, g := range shared {
		if g.CountsAsExpense {
			count(g.Category, g.SpendMinor)
		}
	}
	for _, e := range entries {
		switch {
		case e.AmountMinor == nil:
			out.OtherCurrencyCount++
		// An entry of a group book was counted above.
		case !groups[e.BookID] && e.CountsAsExpense:
			count(e.Category, *e.AmountMinor)
		}
	}
	for _, t := range categories {
		out.ByCategory = append(out.ByCategory, *t)
	}
	slices.SortFunc(out.ByCategory, func(a, b contract.VehicleStatsCostsByCategory) int {
		return cmp.Or(cmp.Compare(b.TotalMinor, a.TotalMinor), collate.Compare(a.Category, b.Category))
	})
	return out, nil
}

// consumptionByUnit summarises the stretches, which come in the order of their dates.
func consumptionByUnit(stretches []vehicles.Stretch) []contract.VehicleStatsConsumption {
	out := []contract.VehicleStatsConsumption{}
	for _, unit := range []string{contract.FuelUnitKWh, "l"} {
		var own []vehicles.Stretch
		for _, s := range stretches {
			if s.Unit == unit {
				own = append(own, s)
			}
		}
		if len(own) == 0 {
			continue
		}
		out = append(out, contract.VehicleStatsConsumption{
			Unit: unit, AveragePer100: vehicles.AverageConsumption(own), StretchCount: int64(len(own)),
			Last: mapSlice(own[max(0, len(own)-lastConsumptionValues):], func(s vehicles.Stretch) contract.VehicleStatsConsumptionLast {
				return wire[contract.VehicleStatsConsumptionLast](s)
			}),
		})
	}
	return out
}

func VehicleStats(c *app.Ctx, assetID string, q contract.VehicleStatsQuery) (contract.VehicleStats, error) {
	return vehicleStats(c, assetID, q.Year)
}
