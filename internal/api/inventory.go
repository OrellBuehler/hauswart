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
}
