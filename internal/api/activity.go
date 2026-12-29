package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpActivityList, core.ListActivity)
	get(contract.OpActivityGet, core.GetActivity)
}
