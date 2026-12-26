package mcp

import (
	"strconv"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// stretchText is `6.84 l/100 km over 600 km` for a full fill that closes a stretch, else empty.
func stretchText(f contract.FuelLog) string {
	if f.ConsumptionPer100 == nil || f.Distance == nil {
		return ""
	}
	return schema.Number(round(*f.ConsumptionPer100, 2)) + " " + f.Unit + "/100 " + f.OdometerUnit + " over " +
		schema.Number(round(*f.Distance, 1)) + " " + f.OdometerUnit
}

// rounded is a number that may be absent, at a number of decimals.
func rounded(value *float64, digits int) any {
	if value == nil {
		return nil
	}
	return round(*value, digits)
}

// priced is a price per unit that may be absent.
func priced(perUnit *float64, currency, per string) any {
	if perUnit == nil {
		return nil
	}
	return rate(*perUnit, currency, per)
}

func fillRow(f contract.FuelLog) row {
	var fullTank any
	if !f.FullTank {
		fullTank = false
	}
	return row{
		{"id", f.ID},
		{"date", f.Date},
		{"odometer", f.Odometer},
		{"odometerUnit", f.OdometerUnit},
		{"quantity", f.Quantity},
		{"unit", f.Unit},
		{"amount", money(f.AmountMinor, f.Currency)},
		{"pricePerUnit", priced(f.PricePerUnitMinor, f.Currency, f.Unit)},
		{"fullTank", fullTank},
		{"missedPrevious", flag(f.MissedPrevious)},
		{"station", f.Station},
		{"notes", f.Notes},
		{"distance", rounded(f.Distance, 1)},
		{"consumptionPer100", rounded(f.ConsumptionPer100, 2)},
		{"costPerDistance", priced(f.CostPerDistanceMinor, f.Currency, f.OdometerUnit)},
		{"costEntryId", f.CostEntryID},
		{"book", f.BookName},
	}
}

// filled is `45.2 l for 78.50 CHF`.
func filled(f contract.FuelLog) string {
	return schema.Number(f.Quantity) + " " + f.Unit + " for " + money(f.AmountMinor, f.Currency)
}

var addFuelLog = &tool{
	name:        "add_fuel_log",
	title:       "Log a fill-up or charge",
	description: "Logs a fill-up (litres) or a charge (kWh) of a vehicle (id, name or plate). odometer is what the display shows when filling up, in the vehicle's own unit (km or mi); quantity is the litres or kWh; amount is the total price as a decimal such as '78.50' in the household currency unless currency is given ('0' for a free charge). It also records the odometer reading (a value lower than the reading before is refused as a typo) and, unless the amount is 0, books a cost entry of the category fuel for the vehicle, in the cost book given by book (name, slug or id, see list_cost_books; an archived book is refused), else the vehicle's own book if it has one, else the default book, paid by the token's user unless paidBy says otherwise and split as that book says unless split is ownership, equal or none. unit defaults to kWh for an electric vehicle and litres otherwise. Consumption is worked out between two full fills: fullTank (default true) says the tank was filled up completely, pass false for a partial fill, and missedPrevious: true when an earlier fill was never logged, so no consumption is worked out across the gap. date defaults to today. The result shows the price per unit and, for a full fill that closes a stretch, the distance and consumption per 100. Working on a task of the receipt queue: pass its id as receiptTaskId (not for a free charge, which books no cost entry to record it on).",
	mode:        creating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"vehicle", vehicleRef()},
		{"odometer", odometerValue().desc("What the odometer shows, in the vehicle's unit")},
		{"quantity", num().positive().max(10_000)},
		{"amount", str().trim().desc("Total price as a decimal, e.g. '78.50'; '0' for a free charge")},
		{"unit", enum(contract.FuelUnits...).opt()},
		{"date", date().opt()},
		{"currency", str().pattern(`^[A-Z]{3}$`, "Invalid string: must match pattern /^[A-Z]{3}$/").opt()},
		{"fullTank", boolean().def(true)},
		{"missedPrevious", boolean().def(false)},
		{"station", str().trim().opt()},
		{"notes", str().trim().opt().desc("Markdown")},
		{"paidBy", text()},
		{"book", text()},
		{"split", enum("ownership", "equal", "none").opt()},
		{"receiptTaskId", receiptTaskIDArg()},
	},
	run: handle(func(s *session, in struct {
		Vehicle        string  `json:"vehicle,omitzero"`
		Odometer       float64 `json:"odometer"`
		Quantity       float64 `json:"quantity,omitzero"`
		Amount         string  `json:"amount,omitzero"`
		Unit           *string `json:"unit,omitzero"`
		Date           *string `json:"date,omitzero"`
		Currency       *string `json:"currency,omitzero"`
		FullTank       bool    `json:"fullTank"`
		MissedPrevious bool    `json:"missedPrevious"`
		Station        *string `json:"station,omitzero"`
		Notes          *string `json:"notes,omitzero"`
		PaidBy         string  `json:"paidBy,omitzero"`
		Book           string  `json:"book,omitzero"`
		Split          *string `json:"split,omitzero"`
		ReceiptTaskID  *string `json:"receiptTaskId,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "vehicle", "amount", "paidBy", "book", "split")
		if err != nil {
			return result{}, err
		}
		asset, err := s.resolveVehicle(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		if b["amountMinor"], err = toMinor(in.Amount, or(in.Currency, s.household.Currency)); err != nil {
			return result{}, err
		}
		if in.PaidBy != "" {
			if b["paidByUserId"], err = s.resolveUser(in.PaidBy); err != nil {
				return result{}, err
			}
		}
		if in.Book != "" {
			if b["bookId"], err = s.bookID(in.Book); err != nil {
				return result{}, err
			}
		}
		fill, err := send(s, contract.OpFuelLogsCreate, b.set("splitMode", in.Split), asset.ID)
		if err != nil {
			return result{}, err
		}
		summary := "Logged " + filled(fill) + " on " + fill.Date + " at " + schema.Number(fill.Odometer) + " " + fill.OdometerUnit +
			" (" + vehicleLabel(asset) + ")."
		if stretch := stretchText(fill); stretch != "" {
			summary += " Consumption " + stretch + "."
		}
		return result{summary: summary, data: ofVehicle(asset, fillRow(fill))}, nil
	}),
}

var listFuelLogs = &tool{
	name:        "list_fuel_logs",
	title:       "List the fuel log of a vehicle",
	description: "The fuel log (Tankbuch) of a vehicle (id, name or plate), newest first: every fill-up or charge with date, odometer, quantity, amount, price per unit and station. A full fill that closes a stretch also has the distance since the previous full fill, the consumption per 100 and the cost per distance (full-to-full: partial fills in between are added up). fullTank is shown only when false (a partial fill) and missedPrevious only when true. Filter by year. Statistics over a period are in get_vehicle_stats; log a fill with add_fuel_log.",
	mode:        reading,
	input: fields{
		{"vehicle", vehicleRef()},
		{"year", safeInt().min(1900).max(2999).opt()},
		{"limit", integer().def(30)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Vehicle string  `json:"vehicle"`
		Year    *int64  `json:"year"`
		Limit   int64   `json:"limit"`
		Cursor  *string `json:"cursor"`
	}) (result, error) {
		asset, err := s.resolveVehicle(in.Vehicle)
		if err != nil {
			return result{}, err
		}
		page, err := get(s, contract.OpFuelLogsList, query{"year": in.Year, "limit": in.Limit, "cursor": in.Cursor}, asset.ID)
		if err != nil {
			return result{}, err
		}
		of := vehicleLabel(asset)
		if in.Year != nil {
			of += " in " + strconv.FormatInt(*in.Year, 10)
		}
		return result{
			summary: plural(len(page.Items), "fuel log entry", "fuel log entries") + " of " + of + "." + moreHint(page.NextCursor),
			data:    ofVehicle(asset, row{{"fills", rows(page.Items, fillRow)}, {"nextCursor", page.NextCursor}}),
		}, nil
	}),
}

var updateFuelLog = &tool{
	name:        "update_fuel_log",
	title:       "Correct a fill-up or charge",
	description: "Corrects a fuel log entry (id from list_fuel_logs); only the fields passed change, as in add_fuel_log; null clears station or notes. Its odometer reading and cost entry follow (amount '0' removes the cost entry).",
	mode:        updating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"id", str()},
		{"date", date().opt()},
		{"odometer", num().opt()},
		{"quantity", num().opt()},
		{"unit", enum(contract.FuelUnits...).opt()},
		{"amount", text()},
		{"currency", text()},
		{"fullTank", boolean().opt()},
		{"missedPrevious", boolean().opt()},
		{"station", clearable()},
		{"notes", clearable().desc("Markdown")},
		{"paidBy", text()},
		{"book", text()},
		{"split", enum("ownership", "equal", "none").opt()},
	},
	run: handle(func(s *session, in struct {
		ID             string             `json:"id,omitzero"`
		Date           *string            `json:"date,omitzero"`
		Odometer       *float64           `json:"odometer,omitzero"`
		Quantity       *float64           `json:"quantity,omitzero"`
		Unit           *string            `json:"unit,omitzero"`
		Amount         *string            `json:"amount,omitzero"`
		Currency       *string            `json:"currency,omitzero"`
		FullTank       *bool              `json:"fullTank,omitzero"`
		MissedPrevious *bool              `json:"missedPrevious,omitzero"`
		Station        schema.Opt[string] `json:"station,omitzero"`
		Notes          schema.Opt[string] `json:"notes,omitzero"`
		PaidBy         string             `json:"paidBy,omitzero"`
		Book           schema.Opt[string] `json:"book,omitzero"`
		Split          *string            `json:"split,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "id", "amount", "paidBy", "book", "split")
		if err != nil {
			return result{}, err
		}
		if in.PaidBy != "" {
			if b["paidByUserId"], err = s.resolveUser(in.PaidBy); err != nil {
				return result{}, err
			}
		}
		book, err := idOf(in.Book, s.bookID)
		if err != nil {
			return result{}, err
		}
		b.set("bookId", book).set("splitMode", in.Split)
		if in.Amount != nil {
			var currency string
			if in.Currency != nil {
				currency = *in.Currency
			} else {
				current, err := get(s, contract.OpFuelLogsGet, nil, in.ID)
				if err != nil {
					return result{}, err
				}
				currency = current.Currency
			}
			if b["amountMinor"], err = toMinor(*in.Amount, currency); err != nil {
				return result{}, err
			}
		}
		if b, err = changes(b); err != nil {
			return result{}, err
		}
		fill, err := send(s, contract.OpFuelLogsUpdate, b, in.ID)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: "Saved the fill of " + fill.Date + ": " + filled(fill) + " at " + schema.Number(fill.Odometer) + " " + fill.OdometerUnit + ".",
			data:    fillRow(fill),
		}, nil
	}),
}
