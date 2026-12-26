package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	read(contract.OpDashboard, core.Dashboard)
	list(contract.OpStats, core.Stats)
}
