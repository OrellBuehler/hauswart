package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/push"
)

func init() {
	read(contract.OpPushDevicesList, push.Devices)
	bind(contract.OpPushDevicesCreate, func(r *Req[none, none, contract.PushDeviceRequest]) (contract.PushDevice, error) {
		return push.Add(r.Ctx, r.Call.Origin(), r.Body)
	})
	bind(contract.OpPushDevicesRenew, func(r *Req[contract.IDParams, none, contract.PushDeviceRequest]) (contract.PushDevice, error) {
		return push.Renew(r.Ctx, r.Call.Origin(), r.Params.ID, r.Body)
	})
	remove(contract.OpPushDevicesDelete, push.Remove)
	bind(contract.OpPushDevicesTest, func(r *Req[contract.IDParams, none, none]) (contract.PushTestResponse, error) {
		return push.SendTest(r.Context(), r.Ctx, r.Params.ID)
	})
	read(contract.OpAppPushGet, push.App)
	bind(contract.OpAppPushCreate, func(r *Req[none, none, contract.AppPushRequest]) (contract.AppPush, error) {
		return push.AddApp(r.Ctx, r.Body)
	})
	bind(contract.OpAppPushRenew, func(r *Req[none, none, contract.AppPushRequest]) (contract.AppPush, error) {
		return push.RenewApp(r.Ctx, r.Body)
	})
	bind(contract.OpAppPushDelete, func(r *Req[none, none, none]) (none, error) { return none{}, push.RemoveApp(r.Ctx) })
	bind(contract.OpAppPushTest, func(r *Req[none, none, none]) (contract.PushTestResponse, error) {
		return push.SendAppTest(r.Context(), r.Ctx)
	})
}
