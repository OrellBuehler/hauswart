package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
)

// asUser puts the caller a TypeScript service is given as an argument into the context.
func asUser(c *app.Ctx, id *string) {
	if id != nil {
		c.User = &app.User{ID: *id}
	}
}

func TestPartsAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/parts.json.gz", map[string]any{
		"createPart": func(c *app.Ctx, in contract.CreatePartRequest, userID *string) (contract.Part, error) {
			asUser(c, userID)
			return CreatePart(c, in)
		},
		"getPart":       getPart,
		"getPartDetail": GetPartDetail,
				"updatePart":    UpdatePart,
		"deletePart":    DeletePart,
		"markOrdered": func(c *app.Ctx, id string, qty *int64) (contract.Part, error) {
			return MarkPartOrdered(c, id, contract.MarkOrderedRequest{Qty: qty})
		},
		"bookStock": func(c *app.Ctx, id string, in struct {
			Delta  int64   `json:"delta"`
			Reason string  `json:"reason"`
			UserID *string `json:"userId"`
			Note   *string `json:"note"`
		}) (contract.Part, error) {
			if err := applyMovement(c, id, movement{delta: in.Delta, reason: in.Reason, userID: in.UserID, note: in.Note}, false); err != nil {
				return contract.Part{}, err
			}
			return getPart(c, id)
		},
		"listParts": func(c *app.Ctx, q contract.ListPartsQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListParts(c, q)
		},
		"listMovements": ListPartMovements,
		"listOrderNow":  OrderNow,

		"listAssetParts": ListAssetParts,
		"linkAssetPart": func(c *app.Ctx, assetID, partID string) (contract.AssetPart, error) {
			return LinkAssetPart(c, assetID, contract.LinkAssetPartRequest{PartID: partID})
		},
		"unlinkAssetPart": UnlinkAssetPart,
		"listTaskParts":   ListTaskParts,
		"linkTaskPart": func(c *app.Ctx, taskID, partID string, qty int64) (contract.TaskPart, error) {
			return LinkTaskPart(c, taskID, contract.LinkTaskPartRequest{PartID: partID, Qty: qty})
		},
		"updateTaskPart": func(c *app.Ctx, taskID, partID string, qty int64) (contract.TaskPart, error) {
			return UpdateTaskPart(c, taskID, partID, contract.UpdateTaskPartRequest{Qty: qty})
		},
		"unlinkTaskPart": UnlinkTaskPart,
	}, "toPartRecord") // takes no database; the part's own answers cover it
}
