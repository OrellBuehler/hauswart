package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestInventoryAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/rooms.json.gz", map[string]any{
		"createRoom": createRoom,
		"getRoom":    getRoom,
		"listRooms":  ListRooms,
		"updateRoom": UpdateRoom,
		"deleteRoom": DeleteRoom,

		"createContact":    CreateContact,
		"getContact":       getContact,
		"getContactDetail": GetContact,
		"listContacts": func(c *app.Ctx, q contract.ListContactsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListContacts(c, q)
		},
		"updateContact":      UpdateContact,
		"deleteContact":      DeleteContact,
		"linkAssetContact":   LinkAssetContact,
		"unlinkAssetContact": UnlinkAssetContact,
		"listAssetContacts":  ListAssetContacts,

		"getHousehold": GetHousehold,
		"updateHousehold": func(c *app.Ctx, patch contract.UpdateHouseholdRequest) (Household, error) {
			_, after, err := updateHousehold(c, patch)
			return after, err
		},

		"createAsset":  createAsset,
		"getAsset":     getAsset,
		"getAssetByQr": GetAssetByQR,
		"listAssets": func(c *app.Ctx, q contract.ListAssetsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListAssets(c, q)
		},
		"updateAsset": updateAsset,
		"deleteAsset": DeleteAsset,
	}, "generateQrSlug")
}
