package api

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpPartsList, core.ListParts)
	create(contract.OpPartsCreate, core.CreatePart)
	read(contract.OpPartsOrderNow, func(c *app.Ctx) (contract.ListOrderNowResponse, error) {
		items, err := core.OrderNow(c)
		return contract.ListOrderNowResponse{Items: items}, err
	})
	get(contract.OpPartsGet, core.GetPartDetail)
	update(contract.OpPartsUpdate, core.UpdatePart)
	remove(contract.OpPartsDelete, core.DeletePart)
	update(contract.OpPartsStock, core.BookStock)
	listOf(contract.OpPartsMovements, core.ListPartMovements)
	update(contract.OpPartsOrdered, core.MarkPartOrdered)

	listOf(contract.OpAssetPartsList, core.ListAssetParts)
	update(contract.OpAssetPartsLink, core.LinkAssetPart)
	bind(contract.OpAssetPartsUnlink, func(r *Req[contract.AssetPartParams, none, none]) (none, error) {
		return none{}, core.UnlinkAssetPart(r.Ctx, r.Params.ID, r.Params.PartID)
	})

	listOf(contract.OpTaskPartsList, core.ListTaskParts)
	update(contract.OpTaskPartsLink, core.LinkTaskPart)
	bind(contract.OpTaskPartsUpdate, func(r *Req[contract.AssetPartParams, none, contract.UpdateTaskPartRequest]) (contract.TaskPart, error) {
		return core.UpdateTaskPart(r.Ctx, r.Params.ID, r.Params.PartID, r.Body)
	})
	bind(contract.OpTaskPartsUnlink, func(r *Req[contract.AssetPartParams, none, none]) (none, error) {
		return none{}, core.UnlinkTaskPart(r.Ctx, r.Params.ID, r.Params.PartID)
	})
}
