package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	read(contract.OpEmergencyGet, core.GetEmergency)
	list(contract.OpEmergencyExport, core.ExportEmergency)
}
