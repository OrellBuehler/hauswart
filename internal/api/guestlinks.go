package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	read(contract.OpGuestLinksList, core.ListGuestLinks)
	bind(contract.OpGuestLinksCreate, func(r *Req[none, none, contract.CreateGuestLinkRequest]) (contract.CreatedGuestLink, error) {
		return core.CreateGuestLink(r.Ctx, r.Body, r.Call.Origin())
	})
	update(contract.OpGuestLinksUpdate, core.UpdateGuestLink)
	remove(contract.OpGuestLinksRevoke, core.RevokeGuestLink)
	bind(contract.OpGuestLinksRotate, func(r *Req[contract.IDParams, none, none]) (contract.CreatedGuestLink, error) {
		return core.RotateGuestLink(r.Ctx, r.Params.ID, r.Call.Origin())
	})
}
