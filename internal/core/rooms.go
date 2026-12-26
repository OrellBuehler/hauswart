package core

import (
	"context"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	roomSlugTaken = "A room with this slug already exists"
	roomOrder     = "ORDER BY sort_order, name, id"
)

func wireRoom(r row.Room) contract.Room { return wire[contract.Room](r, "NotesHTML") }

func roomDetail(r row.Room) contract.Room {
	out := wireRoom(r)
	out.NotesHTML = noteHTML(r.Notes)
	return out
}

func getRoom(c *app.Ctx, id string) (row.Room, error) {
	r, err := db.Get[row.Room](c.DB, id)
	if err != nil || r == nil {
		return row.Room{}, orNotFound(err, "Room")
	}
	return *r, nil
}

func ListRooms(c *app.Ctx, q contract.PaginationQuery) (contract.Page[contract.Room], error) {
	rooms, err := db.List[row.Room](c.DB, roomOrder)
	if err != nil {
		return contract.Page[contract.Room]{}, err
	}
	return paginate(rooms, q.Cursor, q.Limit, wireRoom)
}

func GetRoom(c *app.Ctx, id string) (contract.Room, error) {
	r, err := getRoom(c, id)
	if err != nil {
		return contract.Room{}, err
	}
	return roomDetail(r), nil
}

func createRoom(c *app.Ctx, in contract.CreateRoomRequest) (r row.Room, err error) {
	err = c.Tx(func() error {
		slug, err := slugIn[row.Room](c, in.Slug, in.Name, roomSlugTaken)
		if err != nil {
			return err
		}
		set := db.From(in)
		set["slug"] = slug
		if in.SortOrder == nil {
			if set["sort_order"], err = db.Value[int64](c.DB, "SELECT ifnull(max(sort_order), -1) + 1 FROM rooms"); err != nil {
				return err
			}
		}
		r, err = db.Insert[row.Room](c.DB, set)
		return err
	})
	return r, err
}

func CreateRoom(c *app.Ctx, in contract.CreateRoomRequest) (contract.Room, error) {
	r, err := createRoom(c, in)
	if err != nil {
		return contract.Room{}, err
	}
	return roomDetail(r), nil
}

func UpdateRoom(c *app.Ctx, id string, patch contract.UpdateRoomRequest) (contract.Room, error) {
	r, err := db.UpdateOne[row.Room](c.DB, db.From(patch), "WHERE id = ?", id)
	if db.IsUnique(err) {
		return contract.Room{}, app.Conflict(roomSlugTaken)
	}
	if err != nil || r == nil {
		return contract.Room{}, orNotFound(err, "Room")
	}
	return roomDetail(*r), nil
}

// DeleteRoom: assets and tasks in the room stay, they just lose their room. Its attachments go with it.
func DeleteRoom(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		if err := forgetPlacesOfOthers(c, id); err != nil {
			return err
		}
		if err := deleteByID[row.Room](c, id, "Room"); err != nil {
			return err
		}
		return removeOwnedAttachments(c, "room", id)
	})
}

// areaID is an area id for comparing, without case and punctuation.
func areaID(id string) string {
	return strings.Trim(notSlug.ReplaceAllString(withoutMarks(strings.ToLower(js.Trim(id))), "_"), "_")
}

var umlauts = strings.NewReplacer("ä", "ae", "ö", "oe", "ü", "ue", "ß", "ss")

func areaName(name string) string { return areaID(umlauts.Replace(strings.ToLower(name))) }

func roomWithArea(id string, rooms []row.Room) *row.Room {
	if areaID(id) == "" {
		return nil
	}
	for i := range rooms {
		if a := rooms[i].HAAreaID; a != nil && areaID(*a) == areaID(id) {
			return &rooms[i]
		}
	}
	return nil
}

// fetchAreas are the areas the caller's connection of this kind lists.
func fetchAreas(ctx context.Context, c *app.Ctx, kind string) ([]contract.ProviderArea, error) {
	out, err := runOperation(ctx, c, kind, connectionOwner(kind, c.User.ID), "areas", nil)
	if err != nil {
		return nil, err
	}
	areas, ok := out.([]contract.ProviderArea)
	if !ok {
		return nil, app.NewError(contract.ErrorCodeUpstreamError, "The areas could not be read.").With(map[string]any{"code": "invalid_response"})
	}
	return areas, nil
}

// ListAreas is every area of the connected system, each with the room that already stores its id.
func ListAreas(ctx context.Context, c *app.Ctx, kind string) (contract.ListAreasResponse, error) {
	var out contract.ListAreasResponse
	areas, err := fetchAreas(ctx, c, kind)
	if err != nil {
		return out, err
	}
	rooms, err := db.List[row.Room](c.DB, roomOrder)
	out.Items = mapSlice(areas, func(a contract.ProviderArea) contract.ExternalArea {
		item := contract.ExternalArea{ID: a.ID, Name: a.Name, Floor: a.Floor}
		if r := roomWithArea(a.ID, rooms); r != nil {
			item.RoomID = &r.ID
		}
		return item
	})
	return out, err
}

// ImportAreas takes the chosen areas over as rooms, in the order given. The names come from the connected system, never
// from the caller. Repeating it changes nothing. A room of the same name is taken over instead of being duplicated,
// unless it stores the id of another listed area.
func ImportAreas(ctx context.Context, c *app.Ctx, in contract.ImportRoomAreasRequest) (contract.RoomAreaImport, error) {
	out := contract.RoomAreaImport{Items: []contract.RoomAreaImportItem{}}
	areas, err := fetchAreas(ctx, c, in.Kind)
	if err != nil {
		return out, err
	}
	known := byID(areas, func(a contract.ProviderArea) string { return a.ID })
	listed := byID(areas, func(a contract.ProviderArea) string { return areaID(a.ID) })
	err = c.Tx(func() error {
		out.Items = out.Items[:0]
		rooms, err := db.List[row.Room](c.DB, roomOrder)
		if err != nil {
			return err
		}
		add := func(id, outcome string, r *row.Room) {
			item := contract.RoomAreaImportItem{AreaID: id, Outcome: outcome}
			if r != nil {
				item.Room = ptr(wireRoom(*r))
			}
			out.Items = append(out.Items, item)
		}
		for _, id := range distinct(in.AreaIDs) {
			area, ok := known[id]
			if !ok {
				add(id, "not_found", nil)
				continue
			}
			if r := roomWithArea(area.ID, rooms); r != nil {
				add(id, "unchanged", r)
				continue
			}
			var named *row.Room
			for i, r := range rooms {
				_, taken := listed[areaID(or(r.HAAreaID, ""))]
				if key := areaName(area.Name); key != "" && areaName(r.Name) == key && !taken {
					named = &rooms[i]
					break
				}
			}
			if named != nil {
				linked, err := db.UpdateOne[row.Room](c.DB, db.Set{"ha_area_id": area.ID}, "WHERE id = ?", named.ID)
				if err != nil {
					return err
				}
				*named = *linked
				add(id, "linked", linked)
				continue
			}
			name := js.Cut(js.Trim(area.Name), contract.RoomNameMax)
			if name == "" {
				name = area.ID
			}
			r, err := createRoom(c, contract.CreateRoomRequest{Name: name, HAAreaID: some(area.ID)})
			if err != nil {
				return err
			}
			rooms = append(rooms, r)
			add(id, "created", &r)
		}
		return nil
	})
	return out, err
}
