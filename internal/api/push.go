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
}
