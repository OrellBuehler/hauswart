package core

import (
	"context"
	"fmt"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
	"github.com/orellbuehler/hauswart/internal/vehicles"
)

// fuelVehicle is what a vehicle's details say about its fills: the fuel type decides the unit unless a fill says so, and
// they remember the book the fills go to.
type fuelVehicle struct {
	Kind       string
	FuelType   *string
	CostBookID *string
}

func fuelVehicleOf(c *app.Ctx, assetID string) (fuelVehicle, error) {
	v, err := db.QueryOne[fuelVehicle](c.DB, `SELECT a.kind, d.fuel_type, d.cost_book_id FROM assets a
		LEFT JOIN vehicle_details d ON d.asset_id = a.id WHERE a.id = ?`, assetID)
	if err != nil || v == nil {
		return fuelVehicle{}, orNotFound(err, "Asset")
	}
	if v.Kind != kindVehicle {
		return fuelVehicle{}, app.Invalid("Only vehicles have a fuel log")
	}
	return *v, nil
}

// fuelRecords adds what the fills of one vehicle are shown with: the book and payer of their cost entries, and what the
// stretches of the whole log say about each. Amounts in another currency than the household's count as unknown.
func fuelRecords(c *app.Ctx, assetID string, logs []row.FuelLog) ([]contract.FuelLog, error) {
	h, err := GetHousehold(c)
	if err != nil {
		return nil, err
	}
	stretches, err := fuelStretchesOf(c, assetID, h.Currency)
	if err != nil {
		return nil, err
	}
	byFill := byID(stretches, func(s vehicles.Stretch) string { return s.FillID })
	unit, err := odometerUnitOf(c, assetID)
	if err != nil {
		return nil, err
	}
	var entryIDs []string
	for _, l := range logs {
		if l.CostEntryID != nil {
			entryIDs = append(entryIDs, *l.CostEntryID)
		}
	}
	type entry struct {
		ID           string
		PaidByUserID *string
		BookID       string
		BookName     string
	}
	entries, err := db.Query[entry](c.DB, `SELECT e.id, e.paid_by_user_id, e.book_id, b.name FROM cost_entries e
		JOIN cost_books b ON b.id = e.book_id WHERE e.id IN (?)`, db.In(entryIDs))
	if err != nil {
		return nil, err
	}
	byEntry := byID(entries, func(e entry) string { return e.ID })

	return mapSlice(logs, func(l row.FuelLog) contract.FuelLog {
		out := wire[contract.FuelLog](l, "OdometerUnit", "NotesHTML", "BookID", "BookName", "PaidByUserID",
			"PricePerUnitMinor", "Distance", "ConsumptionPer100", "CostPerDistanceMinor")
		out.OdometerUnit = unit
		if l.CostEntryID != nil {
			if e, booked := byEntry[*l.CostEntryID]; booked {
				out.BookID, out.BookName, out.PaidByUserID = &e.BookID, &e.BookName, e.PaidByUserID
			}
		}
		if l.Currency == h.Currency {
			out.PricePerUnitMinor = vehicles.PricePerUnit(&l.AmountMinor, l.Quantity)
		}
		if s, closes := byFill[l.ID]; closes {
			out.Distance, out.ConsumptionPer100, out.CostPerDistanceMinor = &s.Distance, &s.ConsumptionPer100, s.CostPerDistanceMinor
		}
		return out
	}), nil
}

// fuelStretchesOf are the stretches of a vehicle's whole log, in the household currency.
func fuelStretchesOf(c *app.Ctx, assetID, currency string) ([]vehicles.Stretch, error) {
	fills, err := db.Query[vehicles.Fill](c.DB, `SELECT id, date, odometer, quantity, unit,
		CASE WHEN currency = ? THEN amount_minor END, full_tank, missed_previous FROM fuel_logs WHERE asset_id = ?`,
		currency, assetID)
	return vehicles.Stretches(fills), err
}

func fuelLogRow(c *app.Ctx, id string) (row.FuelLog, error) {
	l, err := db.Get[row.FuelLog](c.DB, id)
	if err != nil || l == nil {
		return row.FuelLog{}, orNotFound(err, "Fuel log entry")
	}
	return *l, nil
}

func getFuelLog(c *app.Ctx, id string) (contract.FuelLog, error) {
	l, err := fuelLogRow(c, id)
	if err != nil {
		return contract.FuelLog{}, err
	}
	records, err := fuelRecords(c, l.AssetID, []row.FuelLog{l})
	if err != nil {
		return contract.FuelLog{}, err
	}
	return records[0], nil
}

// listFuelLogs is newest first by date, then by when entered; keyset pages on (date, created_at, rowid).
func listFuelLogs(c *app.Ctx, assetID string, q contract.ListFuelLogsQuery) (out contract.Page[contract.FuelLog], err error) {
	if err := assertVehicleForRead(c, assetID); err != nil {
		return out, err
	}
	var f db.Filter
	f.Add("asset_id = ?", assetID)
	if q.Year != nil {
		f.Add("date >= ? AND date <= ?", fmt.Sprintf("%04d-01-01", *q.Year), fmt.Sprintf("%04d-12-31", *q.Year))
	}
	if filled(q.Cursor) != nil {
		at, err := app.DecodeCursor[readingCursor](*q.Cursor)
		if err != nil {
			return out, err
		}
		f.Add("(date, created_at, rowid) < (?, ?, ?)", at.D, at.T, at.R)
	}
	type numbered struct {
		row.FuelLog
		Rowid int64
	}
	rows, err := db.Query[numbered](c.DB, "SELECT "+row.FuelLogTable.Cols("")+", rowid FROM fuel_logs "+
		f.Where()+newestReading+" LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return out, err
	}
	rows, out.NextCursor = app.PageOf(rows, q.Limit, func(r numbered) any {
		return readingCursor{r.Date, int64(r.CreatedAt), r.Rowid}
	})
	out.Items, err = fuelRecords(c, assetID, mapSlice(rows, func(r numbered) row.FuelLog { return r.FuelLog }))
	return out, err
}

// fuelBooking is what a request says about the cost entry of a fill beyond what the fill itself says.
type fuelBooking struct {
	bookID, splitMode, receiptTaskID *string
	paidByUserID                     *string
	shares                           []contract.CostShareInput
}

func fuelShares(shares []contract.CostShareInput) []contract.CostPersonShareInput {
	if shares == nil {
		return nil
	}
	return mapSlice(shares, func(s contract.CostShareInput) contract.CostPersonShareInput {
		return contract.CostPersonShareInput{UserID: &s.UserID, ShareBps: s.ShareBps}
	})
}

// bookFuelCost creates the cost entry of a fill and remembers it on the fill.
func bookFuelCost(c *app.Ctx, l row.FuelLog, b fuelBooking, userID *string) error {
	cost, err := CreateCost(c, NewCost{CreatedBy: userID, CreateCostRequest: contract.CreateCostRequest{
		BookID: b.bookID, Date: &l.Date, Title: fuelCostTitle(l.Unit, l.Station), AmountMinor: l.AmountMinor,
		Currency: &l.Currency, Category: "fuel", AssetID: some(l.AssetID), Payee: schema.Maybe(l.Station),
		SplitMode: b.splitMode, Shares: fuelShares(b.shares), PaidByUserID: schema.Maybe(b.paidByUserID),
		Deductible: "unknown", ReceiptTaskID: b.receiptTaskID,
	}})
	if err != nil {
		return err
	}
	_, err = db.Update[row.FuelLog](c.DB, db.Set{"cost_entry_id": cost.ID}, "WHERE id = ?", l.ID)
	return err
}

// bookOfFill is the book a fill's cost entry goes to: the one the request names (an open book, else a 400 on `bookId`),
// else the vehicle's own while that is open, else none, and the default book takes it.
func bookOfFill(c *app.Ctx, remembered, named *string) (*string, error) {
	if named != nil {
		book, err := requireOpenCostBook(c, *named, "bookId")
		return &book.ID, err
	}
	return OpenCostBookID(c, remembered)
}

func writeFuelReading(c *app.Ctx, l row.FuelLog, createdBy *string) error {
	_, _, err := writeOdometer(c, OdometerInput{
		AssetID: l.AssetID, Date: l.Date, Value: l.Odometer, Source: contract.OdometerSourceFuelLog, SourceID: &l.ID,
		CreatedBy: createdBy, ValueField: "odometer",
	})
	return err
}

// createFuelLog logs a fill-up: in one transaction it records the odometer (lower than the reading before is a 400) and,
// unless the fill was free, books a cost entry for the vehicle. Nothing is kept if any part fails.
func createFuelLog(c *app.Ctx, assetID string, in contract.CreateFuelLogRequest, userID *string) (out contract.FuelLog, err error) {
	err = c.Tx(func() error {
		vehicle, err := fuelVehicleOf(c, assetID)
		if err != nil {
			return err
		}
		if filled(in.ReceiptTaskID) != nil && in.AmountMinor == 0 {
			return app.InvalidField("receiptTaskId", "A free fill books no cost entry, so there is nothing to record for a receipt task")
		}
		date := or(in.Date, c.Today)
		if err := assertNotFutureDate(c, date); err != nil {
			return err
		}
		h, err := GetHousehold(c)
		if err != nil {
			return err
		}
		unit := "l"
		if or(vehicle.FuelType, "") == "electric" {
			unit = contract.FuelUnitKWh
		}
		book, err := bookOfFill(c, vehicle.CostBookID, in.BookID)
		if err != nil {
			return err
		}
		l, err := db.Insert[row.FuelLog](c.DB, db.Set{
			"asset_id": assetID, "date": date, "odometer": in.Odometer, "quantity": in.Quantity, "unit": or(in.Unit, unit),
			"amount_minor": in.AmountMinor, "currency": or(in.Currency, h.Currency), "full_tank": in.FullTank,
			"missed_previous": in.MissedPrevious, "station": in.Station.V, "notes": in.Notes.V, "created_by": userID,
			"created_at": c.Instant(),
		})
		if err != nil {
			return err
		}
		if err := writeFuelReading(c, l, userID); err != nil {
			return err
		}
		if in.AmountMinor > 0 {
			paidBy := userID
			if in.PaidByUserID.Set {
				paidBy = in.PaidByUserID.V
			}
			if err := bookFuelCost(c, l, fuelBooking{
				bookID: book, paidByUserID: paidBy, splitMode: in.SplitMode, shares: in.Shares, receiptTaskID: in.ReceiptTaskID,
			}, userID); err != nil {
				return err
			}
		}
		out, err = getFuelLog(c, l.ID)
		return err
	})
	return out, err
}

// writtenNames sets the title and payee the fill now writes on its cost entry, each only if the entry still has what the
// fill wrote there last time: a name somebody changed on the cost entry is theirs and stays.
func writtenNames(c *app.Ctx, patch *contract.UpdateCostRequest, before, after row.FuelLog, entryID string) error {
	entry, err := db.Get[row.CostEntry](c.DB, entryID)
	if err != nil || entry == nil {
		return err
	}
	if entry.Title == fuelCostTitle(before.Unit, before.Station) {
		patch.Title = ptr(fuelCostTitle(after.Unit, after.Station))
	}
	if same(entry.Payee, before.Station) {
		patch.Payee = schema.Maybe(after.Station)
	}
	return nil
}

// updateFuelLog changes a fill. The reading follows the date and the odometer; the cost entry follows the amount, the
// currency, the date, the station, the payer, the split and the book. The fill owns the amount, currency and date of its
// cost entry: they change here and nowhere else. A fill that becomes free loses its cost entry; one that costs something
// now and has none gets one.
func updateFuelLog(c *app.Ctx, id string, patch contract.UpdateFuelLogRequest, userID *string) (out contract.FuelLog, err error) {
	err = c.Tx(func() error {
		current, err := fuelLogRow(c, id)
		if err != nil {
			return err
		}
		if patch.Date != nil {
			if err := assertNotFutureDate(c, *patch.Date); err != nil {
				return err
			}
		}
		vehicle, err := fuelVehicleOf(c, current.AssetID)
		if err != nil {
			return err
		}
		if patch.BookID != nil {
			// The book the entry is in already is always fine, even an archived one; any other has to be open.
			var inBook *string
			if current.CostEntryID != nil {
				if inBook, err = db.QueryOne[string](c.DB, "SELECT book_id FROM cost_entries WHERE id = ?", *current.CostEntryID); err != nil {
					return err
				}
			}
			if !same(inBook, patch.BookID) {
				if _, err := requireOpenCostBook(c, *patch.BookID, "bookId"); err != nil {
					return err
				}
			}
		}
		set := db.From(patch, "paidByUserId", "splitMode", "shares", "bookId")
		set["updated_at"] = c.Instant()
		if _, err := db.Update[row.FuelLog](c.DB, set, "WHERE id = ?", id); err != nil {
			return err
		}
		next, err := fuelLogRow(c, id)
		if err != nil {
			return err
		}
		if patch.Date != nil || patch.Odometer != nil {
			if err := writeFuelReading(c, next, current.CreatedBy); err != nil {
				return err
			}
		}

		booking := patch.PaidByUserID.Set || patch.SplitMode != nil || patch.Shares != nil || patch.BookID != nil
		titleChanged := patch.Station.Set || patch.Unit != nil
		moneyChanged := patch.AmountMinor != nil || patch.Currency != nil
		switch {
		case current.CostEntryID != nil && next.AmountMinor == 0:
			if _, err := db.Update[row.FuelLog](c.DB, db.Set{"cost_entry_id": nil}, "WHERE id = ?", id); err != nil {
				return err
			}
			if err := DeleteCost(c, *current.CostEntryID); err != nil {
				return err
			}
		case current.CostEntryID != nil && (moneyChanged || titleChanged || patch.Date != nil || booking):
			cost := contract.UpdateCostRequest{
				AmountMinor: patch.AmountMinor, Currency: patch.Currency, PaidByUserID: patch.PaidByUserID,
				SplitMode: patch.SplitMode, Shares: fuelShares(patch.Shares), BookID: patch.BookID, Date: patch.Date,
			}
			if titleChanged {
				if err := writtenNames(c, &cost, current, next, *current.CostEntryID); err != nil {
					return err
				}
			}
			if len(db.From(cost)) > 0 {
				if _, err := UpdateCost(c, *current.CostEntryID, cost, &id); err != nil {
					return err
				}
			}
		case current.CostEntryID == nil && moneyChanged && next.AmountMinor > 0:
			book, err := bookOfFill(c, vehicle.CostBookID, patch.BookID)
			if err != nil {
				return err
			}
			paidBy := userID
			if patch.PaidByUserID.Set {
				paidBy = patch.PaidByUserID.V
			}
			if err := bookFuelCost(c, next, fuelBooking{
				bookID: book, paidByUserID: paidBy, splitMode: patch.SplitMode, shares: patch.Shares,
			}, userID); err != nil {
				return err
			}
		}
		out, err = getFuelLog(c, id)
		return err
	})
	return out, err
}

// deleteFuelLog deletes a fill with the reading it wrote and the cost entry it booked (receipts attached to that entry
// go with it).
func deleteFuelLog(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		current, err := fuelLogRow(c, id)
		if err != nil {
			return err
		}
		if _, err := removeReadingsOfSource(c, contract.OdometerSourceFuelLog, id); err != nil {
			return err
		}
		if err := deleteByID[row.FuelLog](c, id, "Fuel log entry"); err != nil {
			return err
		}
		// Last: it removes files, which nothing after it may undo.
		if current.CostEntryID != nil {
			return DeleteCost(c, *current.CostEntryID)
		}
		return nil
	})
}

func withFuelHTML(l contract.FuelLog, err error) (contract.FuelLog, error) {
	if err == nil {
		l.NotesHTML = noteHTML(l.Notes)
	}
	return l, err
}

func ListFuelLogs(c *app.Ctx, assetID string, q contract.ListFuelLogsQuery) (contract.Page[contract.FuelLog], error) {
	page, err := listFuelLogs(c, assetID, q)
	for i := range page.Items {
		page.Items[i].NotesHTML = noteHTML(page.Items[i].Notes)
	}
	return page, err
}

func GetFuelLog(c *app.Ctx, id string) (contract.FuelLog, error) {
	return withFuelHTML(getFuelLog(c, id))
}

// CreateFuelLog also lets the tasks that count on the odometer follow at once: the fill is a reading.
func CreateFuelLog(ctx context.Context, c *app.Ctx, assetID string, in contract.CreateFuelLogRequest) (contract.FuelLog, error) {
	l, err := createFuelLog(c, assetID, in, c.UserID())
	if err == nil {
		err = refreshOdometerReaders(ctx, c, assetID)
	}
	return withFuelHTML(l, err)
}

func UpdateFuelLog(ctx context.Context, c *app.Ctx, id string, patch contract.UpdateFuelLogRequest) (contract.FuelLog, error) {
	l, err := updateFuelLog(c, id, patch, c.UserID())
	if err == nil {
		err = refreshOdometerReaders(ctx, c, l.AssetID)
	}
	return withFuelHTML(l, err)
}

func DeleteFuelLog(ctx context.Context, c *app.Ctx, id string) error {
	l, err := fuelLogRow(c, id)
	if err != nil {
		return err
	}
	if err := deleteFuelLog(c, id); err != nil {
		return err
	}
	return refreshOdometerReaders(ctx, c, l.AssetID)
}
