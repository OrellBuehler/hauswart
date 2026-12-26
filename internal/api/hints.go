package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	listOf(contract.OpAssetHintsList, core.ListAssetHints)
	update(contract.OpAssetHintsCreate, core.CreateHint)
	list(contract.OpHintsList, core.ListHints)
	get(contract.OpHintsGet, core.GetHint)
	update(contract.OpHintsUpdate, core.UpdateHint)
	remove(contract.OpHintsDelete, core.DeleteHint)
}
