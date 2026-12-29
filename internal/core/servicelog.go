package core

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

type joinedServiceLog struct {
	row.ServiceLog
	Rowid        int64
	AssetName    string
	ContactName  *string
	CommentCount int64
	CostTotal    int64
	CostCount    int64
}

// queryServiceLog reads entries with what the API shows of them.
func queryServiceLog(c *app.Ctx, rest string, args ...any) ([]joinedServiceLog, error) {
	return db.Query[joinedServiceLog](c.DB, "SELECT "+row.ServiceLogTable.Cols("s")+", s.rowid, a.name, k.name, "+
		commentCount("service_log", "s.id")+", "+costsOfSQL("service_log_id", "s.id")+
		" FROM service_log s JOIN assets a ON a.id = s.asset_id LEFT JOIN contacts k ON k.id = s.contact_id "+rest, args...)
}

// wireServiceLog adds what the members bear of the entries' costs in group books, which the SQL sum leaves out.
func wireServiceLog(c *app.Ctx, joined []joinedServiceLog) ([]contract.ServiceLogEntry, error) {
	groupCosts, err := groupBookCostsOf(c, "service_log_id", mapSlice(joined, func(j joinedServiceLog) string { return j.ID }))
	if err != nil {
		return nil, err
	}
	return mapSlice(joined, func(j joinedServiceLog) contract.ServiceLogEntry {
		e := wire[contract.ServiceLogEntry](j.ServiceLog, "AssetName", "DescriptionHTML", "ContactName", "Costs", "CommentCount")
		e.AssetName, e.ContactName, e.CommentCount = j.AssetName, j.ContactName, j.CommentCount
		e.Costs = contract.CostsOf{TotalMinor: j.CostTotal + groupCosts[j.ID], Count: j.CostCount}
		return e
	}), nil
}

// listServiceLog is newest first by date, then by when entered; keyset pages on (date, created_at, rowid).
func listServiceLog(c *app.Ctx, q contract.ListServiceLogQuery) (out contract.Page[contract.ServiceLogEntry], err error) {
	var f db.Filter
	if asset := filled(q.AssetID); asset != nil {
		f.Add("s.asset_id = ?", *asset)
	}
	if kind := filled(q.Kind); kind != nil {
		f.Add("s.kind = ?", *kind)
	}
	if from := filled(q.From); from != nil {
		f.Add("s.date >= ?", *from)
	}
	if to := filled(q.To); to != nil {
		f.Add("s.date <= ?", *to)
	}
	if filled(q.Cursor) != nil {
		at, err := app.DecodeCursor[readingCursor](*q.Cursor)
		if err != nil {
			return out, err
		}
		f.Add("(s.date, s.created_at, s.rowid) < (?, ?, ?)", at.D, at.T, at.R)
	}
	joined, err := queryServiceLog(c, f.Where()+" ORDER BY s.date DESC, s.created_at DESC, s.rowid DESC LIMIT ?",
		append(f.Args, q.Limit+1)...)
	if err != nil {
		return out, err
	}
	joined, out.NextCursor = app.PageOf(joined, q.Limit, func(j joinedServiceLog) any {
		return readingCursor{j.Date, int64(j.CreatedAt), j.Rowid}
	})
	out.Items, err = wireServiceLog(c, joined)
	return out, err
}

func getServiceLogEntry(c *app.Ctx, id string) (contract.ServiceLogEntry, error) {
	joined, err := queryServiceLog(c, "WHERE s.id = ?", id)
	if err != nil || len(joined) == 0 {
		return contract.ServiceLogEntry{}, orNotFound(err, "Service log entry")
	}
	out, err := wireServiceLog(c, joined)
	if err != nil {
		return contract.ServiceLogEntry{}, err
	}
	return out[0], nil
}

// getAssetServiceLogEntry is an entry of this asset; anything else is a 404.
func getAssetServiceLogEntry(c *app.Ctx, assetID, entryID string) (contract.ServiceLogEntry, error) {
	e, err := getServiceLogEntry(c, entryID)
	if err == nil && e.AssetID != assetID {
		return contract.ServiceLogEntry{}, app.NotFound("Service log entry")
	}
	return e, err
}

func listAssetServiceLog(c *app.Ctx, assetID string, q contract.ListAssetServiceLogQuery) (contract.Page[contract.ServiceLogEntry], error) {
	if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
		return contract.Page[contract.ServiceLogEntry]{}, err
	}
	return listServiceLog(c, contract.ListServiceLogQuery{Cursor: q.Cursor, Limit: q.Limit, AssetID: &assetID, Kind: q.Kind})
}

func assertServiceContact(c *app.Ctx, id *string) error {
	return refer[row.Contact](c, id, "contactId", "Contact does not exist")
}

// serviceCost: cost and currency go together; a cost gets the household's currency unless one is given.
func serviceCost(c *app.Ctx, cost *int64, currency *string) (*int64, *string, error) {
	if cost == nil {
		return nil, nil, nil
	}
	if currency == nil {
		h, err := GetHousehold(c)
		if err != nil {
			return nil, nil, err
		}
		currency = &h.Currency
	}
	return cost, currency, nil
}

// priceColumns sets an amount and its currency by the same rule.
func priceColumns(c *app.Ctx, set db.Set, amountColumn string, minor *int64, currencyColumn string, currency *string) (err error) {
	set[amountColumn], set[currencyColumn], err = serviceCost(c, minor, currency)
	return err
}

// syncEntryReading keeps the vehicle reading of an entry's odometer value in step with it: written (or moved to the
// entry's date) when the entry has a value, removed when it has none. A value lower than the reading before it is a 400 on
// `odometer`; an asset that is no vehicle cannot take one.
func syncEntryReading(c *app.Ctx, entryID, assetID, date string, odometer *float64, createdBy *string) error {
	if odometer == nil {
		_, err := removeReadingsOfSource(c, contract.OdometerSourceServiceLog, entryID)
		return err
	}
	_, _, err := writeOdometer(c, OdometerInput{
		AssetID: assetID, Date: date, Value: *odometer, Source: contract.OdometerSourceServiceLog, SourceID: &entryID,
		CreatedBy: createdBy, ValueField: "odometer", AssetField: "odometer",
	})
	return err
}

func createServiceLogEntry(c *app.Ctx, assetID string, in contract.CreateServiceLogRequest, createdBy, completionID *string) (out contract.ServiceLogEntry, err error) {
	err = c.Tx(func() error {
		if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
			return err
		}
		if err := assertServiceContact(c, in.ContactID.V); err != nil {
			return err
		}
		noteIDs, err := assertNotesOfAsset(c, assetID, in.ResolvedNoteIDs, "resolvedNoteIds")
		if err != nil {
			return err
		}
		cost, currency, err := serviceCost(c, in.CostMinor.V, in.Currency.V)
		if err != nil {
			return err
		}
		date := or(in.Date, c.Today)
		e, err := db.Insert[row.ServiceLog](c.DB, db.Set{
			"asset_id": assetID, "date": date, "kind": in.Kind, "title": in.Title, "description_md": in.DescriptionMd,
			"contact_id": in.ContactID.V, "completion_id": completionID, "cost_minor": cost, "currency": currency,
			"odometer": in.Odometer.V, "performed_by": in.PerformedBy.V, "created_by": createdBy,
		})
		if err != nil {
			return err
		}
		if err := syncEntryReading(c, e.ID, assetID, date, in.Odometer.V, createdBy); err != nil {
			return err
		}
		if err := resolveNotes(c, noteIDs, e.ID, createdBy); err != nil {
			return err
		}
		out, err = getServiceLogEntry(c, e.ID)
		return err
	})
	return out, err
}

func updateServiceLogEntry(c *app.Ctx, assetID, entryID string, patch contract.UpdateServiceLogRequest, userID *string) (out contract.ServiceLogEntry, err error) {
	err = c.Tx(func() error {
		current, err := getAssetServiceLogEntry(c, assetID, entryID)
		if err != nil {
			return err
		}
		if err := assertServiceContact(c, patch.ContactID.V); err != nil {
			return err
		}
		noteIDs, err := assertNotesOfAsset(c, assetID, patch.ResolvedNoteIDs, "resolvedNoteIds")
		if err != nil {
			return err
		}
		set := db.From(patch, "costMinor", "currency", "resolvedNoteIds")
		// Also set when only notes are resolved, which touches no column of the entry.
		set["updated_at"] = c.Instant()
		if patch.CostMinor.Set || patch.Currency.Set {
			currency := patch.Currency.V
			if currency == nil {
				currency = current.Currency
			}
			cost, currency, err := serviceCost(c, patch.CostMinor.Or(current.CostMinor), currency)
			if err != nil {
				return err
			}
			set["cost_minor"], set["currency"] = cost, currency
		}
		if _, err := db.Update[row.ServiceLog](c.DB, set, "WHERE id = ?", entryID); err != nil {
			return err
		}
		// The reading follows the entry's value and date.
		if patch.Odometer.Set || patch.Date != nil && current.Odometer != nil {
			if err := syncEntryReading(c, entryID, assetID, or(patch.Date, current.Date), patch.Odometer.Or(current.Odometer),
				current.CreatedBy); err != nil {
				return err
			}
		}
		if err := resolveNotes(c, noteIDs, entryID, userID); err != nil {
			return err
		}
		out, err = getServiceLogEntry(c, entryID)
		return err
	})
	return out, err
}

// deleteServiceLogEntry: the notes the entry had resolved are open again, its reading and attachments go with it.
func deleteServiceLogEntry(c *app.Ctx, assetID, entryID string) error {
	err := c.Tx(func() error {
		if _, err := getAssetServiceLogEntry(c, assetID, entryID); err != nil {
			return err
		}
		if err := reopenNotesOf(c, []string{entryID}); err != nil {
			return err
		}
		if err := deleteByID[row.ServiceLog](c, entryID, "Service log entry"); err != nil {
			return err
		}
		_, err := removeReadingsOfSource(c, contract.OdometerSourceServiceLog, entryID)
		return err
	})
	if err != nil {
		return err
	}
	return removeOwnedAttachments(c, "service_log", entryID)
}

// checkCompletionLog is for the service log entry that goes with a completion: checked before the task is completed, so
// that a bad request changes nothing.
func checkCompletionLog(c *app.Ctx, assetID *string, in contract.CompletionServiceLog) error {
	if assetID == nil {
		return app.InvalidField("serviceLog", "The task has no asset to log the work on")
	}
	if err := assertServiceContact(c, in.ContactID.V); err != nil {
		return err
	}
	_, err := assertNotesOfAsset(c, *assetID, in.ResolvedNoteIDs, "serviceLog")
	return err
}

// entryOfCompletion is the entry written with a completion, nil without one.
func entryOfCompletion(c *app.Ctx, completionID string) (*contract.ServiceLogEntry, error) {
	id, err := db.QueryOne[string](c.DB, "SELECT id FROM service_log WHERE completion_id = ?", completionID)
	if err != nil || id == nil {
		return nil, err
	}
	e, err := getServiceLogEntry(c, *id)
	return &e, err
}

// logCompletion writes the entry of a completion, once.
func logCompletion(c *app.Ctx, completionID, assetID, taskTitle string, in contract.CompletionServiceLog, completedDate string, createdBy *string) (contract.ServiceLogEntry, error) {
	if existing, err := entryOfCompletion(c, completionID); err != nil || existing != nil {
		if existing == nil {
			return contract.ServiceLogEntry{}, err
		}
		return *existing, err
	}
	return createServiceLogEntry(c, assetID, contract.CreateServiceLogRequest{
		Date: &completedDate, Kind: in.Kind, Title: or(in.Title, taskTitle), DescriptionMd: or(in.DescriptionMd, ""),
		ContactID: in.ContactID, CostMinor: in.CostMinor, ResolvedNoteIDs: in.ResolvedNoteIDs,
	}, createdBy, &completionID)
}

func withServiceLogHTML(e contract.ServiceLogEntry, err error) (contract.ServiceLogEntry, error) {
	if err == nil {
		e.DescriptionHTML = noteHTML(&e.DescriptionMd)
	}
	return e, err
}

func ListServiceLog(c *app.Ctx, q contract.ListServiceLogQuery) (contract.Page[contract.ServiceLogEntry], error) {
	return listServiceLog(c, q)
}

func ListAssetServiceLog(c *app.Ctx, assetID string, q contract.ListAssetServiceLogQuery) (contract.Page[contract.ServiceLogEntry], error) {
	page, err := listAssetServiceLog(c, assetID, q)
	for i := range page.Items {
		page.Items[i].DescriptionHTML = noteHTML(&page.Items[i].DescriptionMd)
	}
	return page, err
}

func GetServiceLogEntry(c *app.Ctx, assetID, entryID string) (contract.ServiceLogEntry, error) {
	return withServiceLogHTML(getAssetServiceLogEntry(c, assetID, entryID))
}

// CreateServiceLogEntry: an odometer value is a reading, so the tasks that count on the odometer follow at once.
func CreateServiceLogEntry(ctx context.Context, c *app.Ctx, assetID string, in contract.CreateServiceLogRequest) (contract.ServiceLogEntry, error) {
	e, err := createServiceLogEntry(c, assetID, in, c.UserID(), nil)
	if err == nil && e.Odometer != nil {
		err = refreshOdometerReaders(ctx, c, e.AssetID)
	}
	return withServiceLogHTML(e, err)
}

func UpdateServiceLogEntry(ctx context.Context, c *app.Ctx, assetID, entryID string, patch contract.UpdateServiceLogRequest) (contract.ServiceLogEntry, error) {
	e, err := updateServiceLogEntry(c, assetID, entryID, patch, c.UserID())
	if err == nil && (patch.Odometer.Set || e.Odometer != nil) {
		err = refreshOdometerReaders(ctx, c, e.AssetID)
	}
	return withServiceLogHTML(e, err)
}

func DeleteServiceLogEntry(ctx context.Context, c *app.Ctx, assetID, entryID string) error {
	e, err := getAssetServiceLogEntry(c, assetID, entryID)
	if err != nil {
		return err
	}
	if err := deleteServiceLogEntry(c, assetID, entryID); err != nil {
		return err
	}
	if e.Odometer == nil {
		return nil
	}
	return refreshOdometerReaders(ctx, c, assetID)
}
