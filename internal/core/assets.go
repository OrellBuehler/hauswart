package core

import (
	"crypto/rand"
	"errors"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const (
	assetSlugTaken = "An asset with this slug already exists"
	assetRefTaken  = "An asset with this external reference already exists"
	kindVehicle    = "vehicle"
)

// assetRecord is an asset with what the API shows beside its own columns.
type assetRecord struct {
	row.Asset
	RoomName        *string
	ParentAssetName *string
	CommentCount    int64
}

// commentCount is a column with the number of comments on an entity that are not deleted.
func commentCount(entityType, idColumn string) string {
	return "(SELECT count(*) FROM comments WHERE comments.entity_type = '" + entityType + "' AND comments.entity_id = " +
		idColumn + " AND comments.deleted_at IS NULL)"
}

func queryAssets(c *app.Ctx, rest string, args ...any) ([]assetRecord, error) {
	return db.Query[assetRecord](c.DB, "SELECT "+row.AssetTable.Cols("a")+", r.name, p.name, "+commentCount("asset", "a.id")+
		" FROM assets a LEFT JOIN rooms r ON r.id = a.room_id LEFT JOIN assets p ON p.id = a.parent_asset_id "+rest, args...)
}

// generateQRSlug: 10 characters of base32 = 50 random bits: unguessable, short enough for a QR code.
func generateQRSlug() string {
	b := make([]byte, contract.QRSlugLength)
	rand.Read(b)
	for i := range b {
		b[i] = "abcdefghijklmnopqrstuvwxyz234567"[b[i]&31]
	}
	return string(b)
}

func wireAsset(a assetRecord, vehicle *contract.VehicleSummary) contract.Asset {
	out := wire[contract.Asset](a, "NotesHTML", "PhotoURL", "Vehicle", "UsualLifeYears")
	out.UsualLifeYears = schema.Maybe(usualLife(a.Asset))
	if a.PhotoAttachmentID != nil {
		out.PhotoURL = ptr("/api/v1/attachments/" + *a.PhotoAttachmentID + "/thumb")
	}
	out.Vehicle = vehicle
	return out
}

// wireAssets gives the vehicles among them their plate and newest odometer reading.
func wireAssets(c *app.Ctx, records []assetRecord) ([]contract.Asset, error) {
	var ids []string
	for _, a := range records {
		if a.Kind == kindVehicle {
			ids = append(ids, a.ID)
		}
	}
	vehicles := map[string]contract.VehicleSummary{}
	if len(ids) > 0 {
		var err error
		if vehicles, err = vehicleSummaries(c, ids); err != nil {
			return nil, err
		}
	}
	return mapSlice(records, func(a assetRecord) contract.Asset {
		if v, ok := vehicles[a.ID]; ok {
			return wireAsset(a, &v)
		}
		return wireAsset(a, nil)
	}), nil
}

// assetsWithCodeLike are the assets whose serial number or barcode contains the text, compared like plates.
func assetsWithCodeLike(c *app.Ctx, text string) ([]string, error) {
	wanted := codeKey(text)
	if wanted == "" {
		return nil, nil
	}
	type codes struct {
		ID              string
		Serial, Barcode string
	}
	all, err := db.Query[codes](c.DB,
		"SELECT id, serial_number, barcode FROM assets WHERE serial_number IS NOT NULL OR barcode IS NOT NULL")
	var ids []string
	for _, a := range all {
		if strings.Contains(codeKey(a.Serial), wanted) || strings.Contains(codeKey(a.Barcode), wanted) {
			ids = append(ids, a.ID)
		}
	}
	return ids, err
}

func ListAssets(c *app.Ctx, q contract.ListAssetsQuery) (out contract.Page[contract.Asset], err error) {
	var f db.Filter
	if !or(q.IncludeArchived, false) {
		f.Add("a.archived_at IS NULL")
	}
	if q.Kind != nil {
		f.Add("a.kind = ?", *q.Kind)
	}
	if id := filled(q.RoomID); id != nil {
		f.Add("a.room_id = ?", *id)
	}
	if id := filled(q.ParentAssetID); id != nil {
		f.Add("a.parent_asset_id = ?", *id)
	}
	if text := filled(q.Q); text != nil {
		// Found however the number is written: a plate, a serial number, a barcode.
		numbered, err := assetsWithCodeLike(c, *text)
		if err != nil {
			return out, err
		}
		plates, err := vehiclesWithPlateLike(c, *text)
		if err != nil {
			return out, err
		}
		p := likePattern(*text)
		f.Add(`lower(a.name) LIKE ? ESCAPE '\' OR lower(a.manufacturer) LIKE ? ESCAPE '\' OR lower(a.model) LIKE ? ESCAPE '\'
			OR lower(a.category) LIKE ? ESCAPE '\' OR lower(a.species) LIKE ? ESCAPE '\' OR lower(a.serial_number) LIKE ? ESCAPE '\'
			OR lower(a.barcode) LIKE ? ESCAPE '\' OR a.id IN (?)`, p, p, p, p, p, p, p, db.In(append(numbered, plates...)))
	}
	records, err := queryAssets(c, f.Where()+" ORDER BY a.name, a.id", f.Args...)
	if err != nil {
		return out, err
	}
	page, err := app.Paginate(records, q.Cursor, q.Limit)
	if err != nil {
		return out, err
	}
	out.NextCursor = page.NextCursor
	out.Items, err = wireAssets(c, page.Items)
	return out, err
}

func findAsset(c *app.Ctx, where string, args ...any) (assetRecord, error) {
	found, err := queryAssets(c, where, args...)
	if err != nil || len(found) == 0 {
		return assetRecord{}, orNotFound(err, "Asset")
	}
	return found[0], nil
}

func getAsset(c *app.Ctx, id string) (assetRecord, error) { return findAsset(c, "WHERE a.id = ?", id) }

func assetDetail(c *app.Ctx, a assetRecord, err error) (contract.Asset, error) {
	if err != nil {
		return contract.Asset{}, err
	}
	out, err := wireAssets(c, []assetRecord{a})
	if err != nil {
		return contract.Asset{}, err
	}
	out[0].NotesHTML = noteHTML(a.Notes)
	return out[0], nil
}

func GetAsset(c *app.Ctx, id string) (contract.Asset, error) {
	a, err := getAsset(c, id)
	return assetDetail(c, a, err)
}

// GetAssetByQR finds archived ones too.
func GetAssetByQR(c *app.Ctx, slug string) (contract.Asset, error) {
	a, err := findAsset(c, "WHERE a.qr_slug = ?", slug)
	return assetDetail(c, a, err)
}

// assertAssetParent: the vehicle an asset belongs to has to exist and be a vehicle, an asset cannot be its own parent
// and a vehicle has none. own is the asset being changed (nil while it is created) and kind the kind it will have. A
// request that does not name the parent but turns an asset that has one into a vehicle fails on kind.
func assertAssetParent(c *app.Ctx, own *assetRecord, kind string, given bool, parent *string) error {
	switch {
	case !given:
		if kind == kindVehicle && own != nil && filled(own.ParentAssetID) != nil {
			return app.InvalidField("kind", "Unlink the asset from its vehicle before making it a vehicle")
		}
		return nil
	case parent == nil:
		return nil
	case own != nil && *parent == own.ID:
		return app.InvalidField("parentAssetId", "An asset cannot be its own parent")
	case kind == kindVehicle:
		return app.InvalidField("parentAssetId", "A vehicle cannot have a parent")
	}
	p, err := db.Get[row.Asset](c.DB, *parent)
	switch {
	case err != nil:
		return err
	case p == nil:
		return app.InvalidField("parentAssetId", "Parent asset does not exist")
	case p.Kind != kindVehicle:
		return app.InvalidField("parentAssetId", "The parent must be a vehicle")
	}
	return nil
}

func assetConflict(err error) error {
	if !db.IsUnique(err) {
		return err
	}
	if strings.Contains(err.Error(), "external") {
		return app.Conflict(assetRefTaken)
	}
	return app.Conflict(assetSlugTaken)
}

func createAsset(c *app.Ctx, in contract.CreateAssetRequest) (a assetRecord, err error) {
	err = c.Tx(func() error {
		if err := referRoom(c, in.RoomID.V); err != nil {
			return err
		}
		if err := assertAssetParent(c, nil, in.Kind, in.ParentAssetID.Set, in.ParentAssetID.V); err != nil {
			return err
		}
		if err := externalPair(in.ExternalSource.V, in.ExternalRef.V); err != nil {
			return err
		}
		if filled(in.PhotoAttachmentID.V) != nil {
			return app.InvalidField("photoAttachmentId", "Upload the photo to the asset first, then set it with an update")
		}
		set := db.From(in)
		if err := priceColumns(c, set, "replacement_cost_minor", in.ReplacementCostMinor.V, "replacement_cost_currency", in.ReplacementCostCurrency.V); err != nil {
			return err
		}
		if set["slug"], err = slugIn[row.Asset](c, in.Slug, in.Name, assetSlugTaken); err != nil {
			return err
		}
		for attempt := 0; ; attempt++ {
			set["qr_slug"] = generateQRSlug()
			r, err := db.Insert[row.Asset](c.DB, set)
			// The QR slug collided (about 1 in 10^15): draw another.
			if db.IsUnique(err) && strings.Contains(err.Error(), "qr_slug") && attempt < 5 {
				continue
			}
			if err != nil {
				return assetConflict(err)
			}
			a, err = getAsset(c, r.ID)
			return err
		}
	})
	return a, err
}

func CreateAsset(c *app.Ctx, in contract.CreateAssetRequest) (contract.Asset, error) {
	a, err := createAsset(c, in)
	return assetDetail(c, a, err)
}

// words joins them: "a", "a and b", "a, b and c".
func words(items []string) string {
	last := len(items) - 1
	if last < 1 {
		return strings.Join(items, "")
	}
	return strings.Join(items[:last], ", ") + " and " + items[last]
}

func updateAsset(c *app.Ctx, id string, patch contract.UpdateAssetRequest) (a assetRecord, err error) {
	err = c.Tx(func() error {
		current, err := getAsset(c, id)
		if err != nil {
			return err
		}
		kind := or(patch.Kind, current.Kind)
		leavesVehicle := current.Kind == kindVehicle && kind != kindVehicle
		if leavesVehicle {
			held, err := storedVehicleData(c, id)
			if err != nil {
				return err
			}
			if len(held) > 0 {
				return app.InvalidField("kind", "Remove the vehicle's "+words(held)+" before changing its kind")
			}
		}
		if err := referRoom(c, patch.RoomID.V); err != nil {
			return err
		}
		if err := assertAssetParent(c, &current, kind, patch.ParentAssetID.Set, patch.ParentAssetID.V); err != nil {
			return err
		}
		if err := externalPair(patch.ExternalSource.Or(current.ExternalSource), patch.ExternalRef.Or(current.ExternalRef)); err != nil {
			return err
		}
		if photo := filled(patch.PhotoAttachmentID.V); photo != nil {
			if err := assertAssetPhoto(c, id, *photo); err != nil {
				return err
			}
		}
		set := db.From(patch, "archived")
		if patch.ReplacementCostMinor.Set || patch.ReplacementCostCurrency.Set {
			if err := priceColumns(c, set, "replacement_cost_minor", patch.ReplacementCostMinor.Or(current.ReplacementCostMinor),
				"replacement_cost_currency", patch.ReplacementCostCurrency.Or(current.ReplacementCostCurrency)); err != nil {
				return err
			}
		}
		// Dates a person changes are theirs: a linked document no longer overwrites them.
		if !same(patch.WarrantyUntil.Or(current.WarrantyUntil), current.WarrantyUntil) ||
			!same(patch.WarrantyExtendedUntil.Or(current.WarrantyExtendedUntil), current.WarrantyExtendedUntil) {
			set["warranty_source"] = "manual"
		}
		if patch.Archived != nil {
			set["archived_at"] = archivedAt(c, *patch.Archived, current.ArchivedAt)
		}
		if _, err := db.UpdateOne[row.Asset](c.DB, set, "WHERE id = ?", id); err != nil {
			return assetConflict(err)
		}
		// Details saved with nothing in them are no details (see storedVehicleData): they go.
		if leavesVehicle {
			if _, err := db.Delete[row.VehicleDetail](c.DB, "WHERE asset_id = ?", id); err != nil {
				return err
			}
		}
		a, err = getAsset(c, id)
		return err
	})
	return a, err
}

func UpdateAsset(c *app.Ctx, id string, patch contract.UpdateAssetRequest) (contract.Asset, error) {
	a, err := updateAsset(c, id, patch)
	return assetDetail(c, a, err)
}

// DeleteAsset: tasks that referenced the asset stay and lose the link, and so do the accessories of a vehicle. Its
// service log, hints, notes, tire sets, comments and attachments go with it, including the attachments of those (their
// rows are removed by cascade, the attachments have no foreign key to follow). So does the 3D model of a vehicle: its
// row goes by cascade and the stored file is released.
func DeleteAsset(c *app.Ctx, id string) error {
	var model *string
	err := c.Tx(func() error {
		owned := map[string][]string{"asset": {id}}
		for owner, table := range map[string]string{
			"service_log": "service_log", "asset_hint": "asset_hints", "asset_note": "asset_notes", "tire_set": "tire_sets",
		} {
			ids, err := db.Query[string](c.DB, "SELECT id FROM "+table+" WHERE asset_id = ?", id)
			if err != nil {
				return err
			}
			owned[owner] = ids
		}
		var err error
		if model, err = vehicleModelFile(c, id); err != nil {
			return err
		}
		if err := deleteByID[row.Asset](c, id, "Asset"); err != nil {
			return err
		}
		// The readings went with the asset; the signal the tasks read from them has no foreign key to follow.
		errs := []error{forgetOdometerSignal(c, id)}
		for owner, ids := range owned {
			if len(ids) > 0 {
				errs = append(errs, removeOwnedAttachments(c, owner, ids...))
			}
		}
		return errors.Join(errs...)
	})
	if err == nil && model != nil {
		releaseModelFile(c, *model)
	}
	return err
}
