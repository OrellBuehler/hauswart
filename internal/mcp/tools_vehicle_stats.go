package mcp

import (
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

var getVehicleStats = &tool{
	name:        "get_vehicle_stats",
	title:       "A vehicle in numbers",
	description: "Statistics of a vehicle (id, name or plate) for a year or, without year, for all time: the distance driven (from the odometer readings, also per month), what it cost (the vehicle's cost entries that count as an expense, in the household currency, by category and per distance unit), the consumption per 100 (average and the last ten stretches, litres and kWh apart), the price per litre or kWh of the last fills, the tire set that is mounted and the vehicle's next tasks. Consumption needs full fills in the fuel log (add_fuel_log, list_fuel_logs); costs and distance need cost entries and odometer readings. Amounts are decimals in the household currency.",
	mode:        reading,
	input: fields{
		{"vehicle", vehicleRef()},
		{"year", safeInt().min(1990).max(2200).opt()},
	},
	run: handle(func(s *session, in struct {
		Vehicle string `json:"vehicle"`
		Year    *int64 `json:"year"`
	}) (result, error) {
		asset, err := s.resolveVehicle(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		stats, err := get(s, contract.OpVehicleStats, query{"year": in.Year}, asset.ID)
		if err != nil {
			return result{}, err
		}
		unit, currency := stats.OdometerUnit, stats.Costs.Currency
		var averages []string
		for _, c := range stats.Consumption {
			if c.AveragePer100 != nil {
				averages = append(averages, schema.Number(round(*c.AveragePer100, 2))+" "+c.Unit+"/100 "+unit)
			}
		}
		cost := money(stats.Costs.TotalMinor, currency) + " in costs"
		if stats.CostPerDistanceMinor != nil {
			cost += " (" + rate(*stats.CostPerDistanceMinor, currency, unit) + ")"
		}
		parts := []string{schema.Number(round(stats.Distance, 1)) + " " + unit + " driven", cost}
		if len(averages) > 0 {
			parts = append(parts, "consumption "+strings.Join(averages, ", "))
		}
		year := "all time"
		if stats.Year != nil {
			year = strconv.FormatInt(*stats.Year, 10)
		}
		var tireSet any
		if stats.TireSet != nil {
			tireSet = tireRow(*stats.TireSet)
		}
		return result{
			summary: vehicleLabel(asset) + " (" + year + "): " + strings.Join(parts, "; ") + ".",
			data: ofVehicle(asset, row{
				{"year", stats.Year},
				{"from", stats.From},
				{"to", stats.To},
				{"unit", unit},
				{"distance", round(stats.Distance, 1)},
				{"distanceByMonth", rows(stats.DistanceByMonth, func(m contract.VehicleStatsDistanceByMonth) row {
					return row{{"month", m.Month}, {"distance", round(m.Distance, 1)}}
				})},
				{"costs", row{
					{"total", money(stats.Costs.TotalMinor, currency)},
					{"count", stats.Costs.Count},
					{"byCategory", rows(stats.Costs.ByCategory, func(c contract.VehicleStatsCostsByCategory) row {
						return row{{"category", c.Category}, {"total", money(c.TotalMinor, currency)}, {"count", c.Count}}
					})},
					{"otherCurrencyEntries", count(stats.Costs.OtherCurrencyCount)},
				}},
				{"costPerDistance", priced(stats.CostPerDistanceMinor, currency, unit)},
				{"consumption", rows(stats.Consumption, func(c contract.VehicleStatsConsumption) row {
					return row{
						{"unit", c.Unit},
						{"averagePer100", rounded(c.AveragePer100, 2)},
						{"stretches", c.StretchCount},
						{"last", rows(c.Last, func(l contract.VehicleStatsConsumptionLast) row {
							return row{{"date", l.Date}, {"distance", round(l.Distance, 1)}, {"quantity", round(l.Quantity, 1)},
								{"per100", round(l.ConsumptionPer100, 2)}}
						})},
					}
				})},
				{"priceTrend", rows(stats.PriceTrend, func(p contract.VehicleStatsPriceTrend) row {
					return row{{"date", p.Date}, {"price", rate(p.PricePerUnitMinor, currency, p.Unit)}}
				})},
				{"tireSet", tireSet},
				{"nextTasks", rows(stats.NextTasks, dashboardTaskRow)},
			}),
		}, nil
	}),
}
