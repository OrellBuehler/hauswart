package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	read(contract.OpHouseholdGet, core.ReadHousehold)
	create(contract.OpHouseholdUpdate, core.UpdateHousehold)

	list(contract.OpRoomsList, core.ListRooms)
	create(contract.OpRoomsCreate, core.CreateRoom)
	get(contract.OpRoomsGet, core.GetRoom)
	update(contract.OpRoomsUpdate, core.UpdateRoom)
	remove(contract.OpRoomsDelete, core.DeleteRoom)
	bind(contract.OpRoomsImportAreas, func(r *Req[none, none, contract.ImportRoomAreasRequest]) (contract.RoomAreaImport, error) {
		return core.ImportAreas(r.Context(), r.Ctx, r.Body)
	})

	list(contract.OpContactsList, core.ListContacts)
	create(contract.OpContactsCreate, core.CreateContact)
	get(contract.OpContactsGet, core.GetContact)
	update(contract.OpContactsUpdate, core.UpdateContact)
	remove(contract.OpContactsDelete, core.DeleteContact)
	listOf(contract.OpAssetContactsList, core.ListAssetContacts)
	update(contract.OpAssetContactsLink, core.LinkAssetContact)
	bind(contract.OpAssetContactsUnlink, func(r *Req[contract.AssetContactParams, none, none]) (none, error) {
		return none{}, core.UnlinkAssetContact(r.Ctx, r.Params.ID, r.Params.LinkID)
	})

	list(contract.OpAssetsList, core.ListAssets)
	create(contract.OpAssetsCreate, core.CreateAsset)
	get(contract.OpAssetsGet, core.GetAsset)
	bind(contract.OpAssetsByQR, func(r *Req[contract.AssetByQRParams, none, none]) (contract.Asset, error) {
		return core.GetAssetByQR(r.Ctx, r.Params.QRSlug)
	})
	update(contract.OpAssetsUpdate, core.UpdateAsset)
	remove(contract.OpAssetsDelete, core.DeleteAsset)

	list(contract.OpFloorPlansList, core.ListFloorPlans)
	get(contract.OpFloorPlansGet, core.GetFloorPlan)
	create(contract.OpFloorPlansSaveScan, core.SaveScan)
	update(contract.OpFloorPlansUpdate, core.UpdateFloorPlan)
	remove(contract.OpFloorPlansDelete, core.DeleteFloorPlan)
	bind(contract.OpFloorPlanRoomsUpdate, func(r *Req[contract.FloorPlanRoomParams, none, contract.UpdateFloorPlanRoomRequest]) (contract.FloorPlanRoom, error) {
		return core.UpdatePlanRoom(r.Ctx, r.Params.ID, r.Params.PlanRoomID, r.Body)
	})
	bind(contract.OpFloorPlanRoomsDelete, func(r *Req[contract.FloorPlanRoomParams, none, none]) (none, error) {
		return none{}, core.DeletePlanRoom(r.Ctx, r.Params.ID, r.Params.PlanRoomID)
	})
	update(contract.OpFloorPlanAssetsPlace, core.PlaceAsset)
	remove(contract.OpFloorPlanAssetsRemove, core.UnplaceAsset)
}
