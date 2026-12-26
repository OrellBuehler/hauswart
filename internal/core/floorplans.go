package core

import (
	"fmt"
	"math"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

type planPoint struct{ x, y float64 }

func corner(p contract.FloorPlanPoint) planPoint { return planPoint{float64(p.X), float64(p.Y)} }

// areaSqm is the area of a floor in square metres with one decimal.
func areaSqm(corners []contract.FloorPlanPoint) float64 {
	twice := 0.0
	for i, p := range corners {
		a, b := corner(p), corner(corners[(i+1)%len(corners)])
		twice += a.x*b.y - b.x*a.y
	}
	return js.Round(math.Abs(twice)/2/100_000) / 10
}

func onPolygon(corners []contract.FloorPlanPoint, p planPoint) bool {
	inside := false
	for i := range corners {
		a, b := corner(corners[i]), corner(corners[(i+len(corners)-1)%len(corners)])
		if a.y > p.y != (b.y > p.y) && p.x < (b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x {
			inside = !inside
		}
	}
	return inside
}

func nearestOnSegment(a, b, p planPoint) planPoint {
	dx, dy := b.x-a.x, b.y-a.y
	length := dx*dx + dy*dy
	if length == 0 {
		return a
	}
	t := min(1, max(0, ((p.x-a.x)*dx+(p.y-a.y)*dy)/length))
	return planPoint{a.x + t*dx, a.y + t*dy}
}

// onFloor is the point when it lies on the floor, else the nearest point of its edge, in whole millimetres.
func onFloor(corners []contract.FloorPlanPoint, x, y int64) (int64, int64) {
	p := planPoint{float64(x), float64(y)}
	if onPolygon(corners, p) {
		return x, y
	}
	distance := func(q planPoint) float64 { return math.Hypot(p.x-q.x, p.y-q.y) }
	best := corner(corners[0])
	for i := range corners {
		if q := nearestOnSegment(corner(corners[i]), corner(corners[(i+1)%len(corners)]), p); distance(q) < distance(best) {
			best = q
		}
	}
	return int64(js.Round(best.x)), int64(js.Round(best.y))
}

// forgetPlacesOfOthers forgets the places in the shape of a room of assets that have left the room. They wait there for
// the asset to come back; when the shape stops standing for the room they would show up again and follow it into the
// next one.
func forgetPlacesOfOthers(c *app.Ctx, roomID string) error {
	_, err := db.Delete[row.FloorPlanAsset](c.DB, `WHERE plan_room_id IN (SELECT id FROM floor_plan_rooms WHERE room_id = ?)
		AND asset_id IN (SELECT id FROM assets WHERE room_id IS NULL OR room_id <> ?)`, roomID, roomID)
	return err
}

type placedAsset struct {
	contract.FloorPlanAsset
	PlanRoomID string
	RoomID     *string
}

func queryPlacedAssets(c *app.Ctx, rest string, args ...any) ([]placedAsset, error) {
	return db.Query[placedAsset](c.DB, `SELECT a.id, a.name, a.kind, a.category, p.x, p.y, p.plan_room_id, a.room_id
		FROM floor_plan_assets p JOIN assets a ON a.id = p.asset_id `+rest, args...)
}

// planRooms are the shapes of plans, by plan. An asset shows where it was placed only while it belongs to that room: one
// that moved to another room (its form, an import) leaves the plan by itself and is back in its place when it returns.
func planRooms(c *app.Ctx, planIDs []string) (map[string][]contract.FloorPlanRoom, error) {
	type shape struct {
		row.FloorPlanRoom
		RoomName *string
	}
	// The rooms of one scan are stored within a millisecond: the row id keeps the order they were scanned in.
	shapes, err := db.Query[shape](c.DB, "SELECT "+row.FloorPlanRoomTable.Cols("s")+`, r.name FROM floor_plan_rooms s
		LEFT JOIN rooms r ON r.id = s.room_id WHERE s.plan_id IN (?) ORDER BY s.created_at, s.rowid`, db.In(planIDs))
	if err != nil {
		return nil, err
	}
	placed, err := queryPlacedAssets(c, "WHERE a.archived_at IS NULL AND a.kind <> 'vehicle' ORDER BY a.name, a.id")
	if err != nil {
		return nil, err
	}
	out := map[string][]contract.FloorPlanRoom{}
	for _, s := range shapes {
		r := wire[contract.FloorPlanRoom](s, "AreaSqm", "Assets")
		r.AreaSqm, r.Assets = areaSqm(s.Geometry.Floor), []contract.FloorPlanAsset{}
		for _, a := range placed {
			if a.PlanRoomID == s.ID && (s.RoomID == nil || same(a.RoomID, s.RoomID)) {
				r.Assets = append(r.Assets, a.FloorPlanAsset)
			}
		}
		out[s.PlanID] = append(out[s.PlanID], r)
	}
	return out, nil
}

func wireFloorPlans(c *app.Ctx, plans []row.FloorPlan) ([]contract.FloorPlan, error) {
	shapes, err := planRooms(c, mapSlice(plans, func(p row.FloorPlan) string { return p.ID }))
	return mapSlice(plans, func(p row.FloorPlan) contract.FloorPlan {
		out := wire[contract.FloorPlan](p, "Rooms")
		if out.Rooms = shapes[p.ID]; out.Rooms == nil {
			out.Rooms = []contract.FloorPlanRoom{}
		}
		return out
	}), err
}

func ListFloorPlans(c *app.Ctx, q contract.PaginationQuery) (out contract.Page[contract.FloorPlan], err error) {
	all, err := db.List[row.FloorPlan](c.DB, "ORDER BY sort_order, created_at, id")
	if err != nil {
		return out, err
	}
	page, err := app.Paginate(all, q.Cursor, q.Limit)
	if err != nil {
		return out, err
	}
	out.NextCursor = page.NextCursor
	out.Items, err = wireFloorPlans(c, page.Items)
	return out, err
}

func GetFloorPlan(c *app.Ctx, id string) (contract.FloorPlan, error) {
	p, err := db.Get[row.FloorPlan](c.DB, id)
	if err != nil || p == nil {
		return contract.FloorPlan{}, orNotFound(err, "Floor plan")
	}
	plans, err := wireFloorPlans(c, []row.FloorPlan{*p})
	return plans[0], err
}

const planRoomGone = "Room on the floor plan"

func planRoomRow(c *app.Ctx, planID, id string) (row.FloorPlanRoom, error) {
	s, err := db.Find[row.FloorPlanRoom](c.DB, "WHERE id = ? AND plan_id = ?", id, planID)
	if err != nil || s == nil {
		return row.FloorPlanRoom{}, orNotFound(err, planRoomGone)
	}
	return *s, nil
}

func shapeOfRoom(c *app.Ctx, roomID string) (*row.FloorPlanRoom, error) {
	return db.Find[row.FloorPlanRoom](c.DB, "WHERE room_id = ?", roomID)
}

// putAsset writes the place and moves the asset into the room the shape stands for.
func putAsset(c *app.Ctx, s row.FloorPlanRoom, asset row.Asset, x, y int64) error {
	x, y = onFloor(s.Geometry.Floor, x, y)
	_, err := db.InsertOr[row.FloorPlanAsset](c.DB, db.Set{"asset_id": asset.ID, "plan_room_id": s.ID, "x": x, "y": y},
		`ON CONFLICT(asset_id) DO UPDATE SET plan_room_id = excluded.plan_room_id, x = excluded.x, y = excluded.y,
		updated_at = excluded.updated_at`)
	if err != nil || s.RoomID == nil || same(s.RoomID, asset.RoomID) {
		return err
	}
	_, err = db.Update[row.Asset](c.DB, db.Set{"room_id": s.RoomID}, "WHERE id = ?", asset.ID)
	return err
}

// placeable is the asset, when it exists; a vehicle has no room and so no place.
func placeable(c *app.Ctx, assetID string) (*row.Asset, error) {
	a, err := db.Get[row.Asset](c.DB, assetID)
	if a != nil && a.Kind == kindVehicle {
		return nil, app.InvalidField("assetId", "A vehicle has no place on a floor plan")
	}
	return a, err
}

// SaveScan stores what a scan measured, in one transaction: the plan (a new one when only a name is given), rooms and
// devices that do not exist yet, the shapes and the places. A room that is on a plan already gets the new shape and moves
// to this plan; its devices keep their places, brought back onto the floor where the new one is smaller.
func SaveScan(c *app.Ctx, in contract.SaveFloorPlanScanRequest) (out contract.FloorPlan, err error) {
	err = c.Tx(func() error {
		planID, err := planOfScan(c, in)
		if err != nil {
			return err
		}
		for _, scanned := range in.Rooms {
			if err := saveScannedRoom(c, planID, scanned); err != nil {
				return err
			}
		}
		n, err := db.Count[row.FloorPlanRoom](c.DB, "WHERE plan_id = ?", planID)
		if err != nil {
			return err
		}
		if n > contract.FloorPlanMaxRooms {
			return app.InvalidField("rooms", fmt.Sprintf("A floor plan holds at most %d rooms", contract.FloorPlanMaxRooms))
		}
		out, err = GetFloorPlan(c, planID)
		return err
	})
	return out, err
}

func planOfScan(c *app.Ctx, in contract.SaveFloorPlanScanRequest) (string, error) {
	if in.PlanID != nil {
		known, err := exists[row.FloorPlan](c, *in.PlanID)
		if err != nil || !known {
			return "", orNotFound(err, "Floor plan")
		}
		return *in.PlanID, nil
	}
	order, err := db.Value[int64](c.DB, "SELECT ifnull(max(sort_order), -1) + 1 FROM floor_plans")
	if err != nil {
		return "", err
	}
	p, err := db.Insert[row.FloorPlan](c.DB, db.Set{"name": *in.Name, "sort_order": order})
	return p.ID, err
}

func saveScannedRoom(c *app.Ctx, planID string, scanned contract.SaveFloorPlanScanRequestRoom) error {
	roomID := scanned.RoomID
	if err := refer[row.Room](c, roomID, "rooms", "Room does not exist"); err != nil {
		return err
	}
	if scanned.NewRoom != nil {
		created, err := createRoom(c, contract.CreateRoomRequest{Name: scanned.NewRoom.Name, Icon: scanned.NewRoom.Icon})
		if err != nil {
			return err
		}
		roomID = &created.ID
	}
	set := db.From(scanned, "roomId", "newRoom", "assets", "geometry")
	set["plan_id"], set["room_id"], set["geometry"] = planID, roomID, contract.FloorPlanGeometry(scanned.Geometry)
	var known *row.FloorPlanRoom
	var err error
	if roomID != nil {
		if known, err = shapeOfRoom(c, *roomID); err != nil {
			return err
		}
	}
	var shape row.FloorPlanRoom
	if known == nil {
		shape, err = db.Insert[row.FloorPlanRoom](c.DB, set)
	} else if known, err = db.UpdateOne[row.FloorPlanRoom](c.DB, set, "WHERE id = ?", known.ID); err == nil {
		shape = *known
		err = bringBackOntoFloor(c, shape)
	}
	if err != nil {
		return err
	}
	for _, item := range scanned.Assets {
		asset, err := scannedAsset(c, item, roomID)
		if err != nil {
			return err
		}
		if err := putAsset(c, shape, asset, item.X, item.Y); err != nil {
			return err
		}
	}
	return nil
}

func scannedAsset(c *app.Ctx, item contract.SaveFloorPlanScanRequestRoomAsset, roomID *string) (row.Asset, error) {
	if item.NewAsset != nil {
		created, err := createAsset(c, contract.CreateAssetRequest{Kind: contract.AssetKindDevice, Name: item.NewAsset.Name,
			Category: item.NewAsset.Category, RoomID: schema.Maybe(roomID)})
		return created.Asset, err
	}
	a, err := placeable(c, *item.AssetID)
	if err != nil {
		return row.Asset{}, err
	}
	if a == nil {
		return row.Asset{}, app.InvalidField("rooms", "Asset does not exist")
	}
	return *a, nil
}

func bringBackOntoFloor(c *app.Ctx, s row.FloorPlanRoom) error {
	placed, err := db.List[row.FloorPlanAsset](c.DB, "WHERE plan_room_id = ?", s.ID)
	for _, p := range placed {
		x, y := onFloor(s.Geometry.Floor, p.X, p.Y)
		if x == p.X && y == p.Y {
			continue
		}
		if _, err := db.Update[row.FloorPlanAsset](c.DB, db.Set{"x": x, "y": y}, "WHERE asset_id = ?", p.AssetID); err != nil {
			return err
		}
	}
	return err
}

func UpdateFloorPlan(c *app.Ctx, id string, patch contract.UpdateFloorPlanRequest) (contract.FloorPlan, error) {
	p, err := db.UpdateOne[row.FloorPlan](c.DB, db.From(patch), "WHERE id = ?", id)
	if err != nil || p == nil {
		return contract.FloorPlan{}, orNotFound(err, "Floor plan")
	}
	return GetFloorPlan(c, id)
}

// DeleteFloorPlan: the shapes and places go with the plan; rooms and assets stay as they are.
func DeleteFloorPlan(c *app.Ctx, id string) error {
	return deleteByID[row.FloorPlan](c, id, "Floor plan")
}

// UpdatePlanRoom moves or turns a shape, or says which room it stands for. The devices that stand in it follow it into the
// new room: they are where they were, only the name on the shape was wrong.
func UpdatePlanRoom(c *app.Ctx, planID, id string, patch contract.UpdateFloorPlanRoomRequest) (out contract.FloorPlanRoom, err error) {
	err = c.Tx(func() error {
		s, err := planRoomRow(c, planID, id)
		if err != nil {
			return err
		}
		if patch.RoomID.Set && !same(patch.RoomID.V, s.RoomID) {
			if err := changeRoomOfShape(c, s, patch.RoomID.V); err != nil {
				return err
			}
		}
		if _, err = db.Update[row.FloorPlanRoom](c.DB, db.From(patch), "WHERE id = ?", id); err != nil {
			return err
		}
		out, err = planRoom(c, planID, id)
		return err
	})
	return out, err
}

func changeRoomOfShape(c *app.Ctx, s row.FloorPlanRoom, roomID *string) error {
	if s.RoomID != nil {
		if err := forgetPlacesOfOthers(c, *s.RoomID); err != nil {
			return err
		}
	}
	if roomID == nil {
		return nil
	}
	if err := referRoom(c, roomID); err != nil {
		return err
	}
	if other, err := shapeOfRoom(c, *roomID); err != nil {
		return err
	} else if other != nil {
		return app.Conflict("This room is on a floor plan already").With(map[string]any{"code": "room_on_plan"})
	}
	shown, err := planRoom(c, s.PlanID, s.ID)
	if err != nil || len(shown.Assets) == 0 {
		return err
	}
	standing := mapSlice(shown.Assets, func(a contract.FloorPlanAsset) string { return a.AssetID })
	_, err = db.Update[row.Asset](c.DB, db.Set{"room_id": roomID}, "WHERE id IN (?)", db.In(standing))
	return err
}

func planRoom(c *app.Ctx, planID, id string) (contract.FloorPlanRoom, error) {
	shapes, err := planRooms(c, []string{planID})
	i := slices.IndexFunc(shapes[planID], func(s contract.FloorPlanRoom) bool { return s.ID == id })
	if i < 0 {
		return contract.FloorPlanRoom{}, orNotFound(err, planRoomGone)
	}
	return shapes[planID][i], nil
}

func DeletePlanRoom(c *app.Ctx, planID, id string) error {
	n, err := db.Delete[row.FloorPlanRoom](c.DB, "WHERE id = ? AND plan_id = ?", id, planID)
	if err != nil || n == 0 {
		return orNotFound(err, planRoomGone)
	}
	return nil
}

func PlaceAsset(c *app.Ctx, assetID string, in contract.PlaceAssetRequest) (out contract.FloorPlanAsset, err error) {
	err = c.Tx(func() error {
		asset, err := placeable(c, assetID)
		if err != nil || asset == nil {
			return orNotFound(err, "Asset")
		}
		s, err := db.Get[row.FloorPlanRoom](c.DB, in.PlanRoomID)
		if err != nil {
			return err
		}
		if s == nil {
			return app.InvalidField("planRoomId", "Room is not on a floor plan")
		}
		if err := putAsset(c, *s, *asset, in.X, in.Y); err != nil {
			return err
		}
		placed, err := queryPlacedAssets(c, "WHERE a.id = ?", assetID)
		if err == nil {
			out = placed[0].FloorPlanAsset
		}
		return err
	})
	return out, err
}

// UnplaceAsset takes the asset off the plan; it stays in its room.
func UnplaceAsset(c *app.Ctx, assetID string) error {
	n, err := db.Delete[row.FloorPlanAsset](c.DB, "WHERE asset_id = ?", assetID)
	if err != nil || n == 0 {
		return orNotFound(err, "Place on the floor plan")
	}
	return nil
}
