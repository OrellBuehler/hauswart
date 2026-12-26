package core

import (
	"cmp"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
)

// warrantyStatus: a warranty holds through its last day, on which it is expiring; the day after it is expired.
func warrantyStatus(effectiveUntil, today string) (status string, daysLeft int64) {
	daysLeft = int64(dates.DiffDays(effectiveUntil, today))
	switch {
	case daysLeft < 0:
		return contract.WarrantyStatusExpired, daysLeft
	case daysLeft <= contract.WarrantyExpiringDays:
		return contract.WarrantyStatusExpiring, daysLeft
	}
	return contract.WarrantyStatusValid, daysLeft
}

// allWarranties is every active asset with a warranty, the one that ends first on top. An asset whose stored date is not
// a calendar date is left out and logged.
func allWarranties(c *app.Ctx) ([]contract.Warranty, error) {
	type stored struct {
		AssetID, AssetName                                 string
		RoomName, Manufacturer, Model                      *string
		PurchaseDate, WarrantyUntil, WarrantyExtendedUntil *string
	}
	assets, err := db.Query[stored](c.DB, `SELECT a.id, a.name, r.name, a.manufacturer, a.model, a.purchase_date,
		a.warranty_until, a.warranty_extended_until FROM assets a LEFT JOIN rooms r ON r.id = a.room_id
		WHERE a.archived_at IS NULL AND (a.warranty_until IS NOT NULL OR a.warranty_extended_until IS NOT NULL)`)
	if err != nil {
		return nil, err
	}
	out := make([]contract.Warranty, 0, len(assets))
	for _, a := range assets {
		until := max(or(a.WarrantyUntil, ""), or(a.WarrantyExtendedUntil, ""))
		if !dates.IsValid(until) {
			logs.Warn("warranties.list_skipped", "assetId", a.AssetID)
			continue
		}
		w := wire[contract.Warranty](a, "EffectiveUntil", "Status", "DaysLeft")
		w.EffectiveUntil = until
		w.Status, w.DaysLeft = warrantyStatus(until, c.Today)
		out = append(out, w)
	}
	slices.SortFunc(out, func(a, b contract.Warranty) int {
		return cmp.Or(cmp.Compare(a.EffectiveUntil, b.EffectiveUntil), collate.Compare(a.AssetName, b.AssetName),
			cmp.Compare(a.AssetID, b.AssetID))
	})
	return out, nil
}

func ListWarranties(c *app.Ctx, q contract.ListWarrantiesQuery) (contract.Page[contract.Warranty], error) {
	all, err := allWarranties(c)
	if err != nil {
		return contract.Page[contract.Warranty]{}, err
	}
	if status := filled(q.Status); status != nil {
		all = slices.DeleteFunc(all, func(w contract.Warranty) bool { return w.Status != *status })
	}
	return app.Paginate(all, q.Cursor, q.Limit)
}

// dashboardWarranties are those expiring, or expired no longer ago than the grace.
func dashboardWarranties(c *app.Ctx) ([]contract.Warranty, error) {
	all, err := allWarranties(c)
	return slices.DeleteFunc(all, func(w contract.Warranty) bool {
		return w.Status != contract.WarrantyStatusExpiring &&
			(w.Status != contract.WarrantyStatusExpired || -w.DaysLeft > contract.WarrantyExpiredGraceDays)
	}), err
}
