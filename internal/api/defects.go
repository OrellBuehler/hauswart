package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpDefectsList, core.ListDefects)
	bind(contract.OpDefectsCreate, func(r *Req[none, none, contract.CreateDefectRequest]) (contract.Defect, error) {
		d, err := core.CreateDefect(r.Ctx, r.Body)
		if err == nil {
			core.NotifyNewDefect(r.Context(), r.Ctx, d.ID, d.Title)
		}
		return d, err
	})
	list(contract.OpDefectsExport, core.ExportDefects)
	get(contract.OpDefectsGet, core.GetDefectDetail)
	update(contract.OpDefectsUpdate, core.UpdateDefect)
	remove(contract.OpDefectsDelete, core.DeleteDefect)
	update(contract.OpDefectsStatus, core.ChangeDefectStatus)
	update(contract.OpDefectsAddEvent, core.AddDefectEvent)
	get(contract.OpDefectsTimeline, core.DefectTimeline)

	listOf(contract.OpAssetNotesList, core.ListNotes)
	update(contract.OpAssetNotesCreate, core.CreateNote)
	update(contract.OpAssetNotesUpdate, core.UpdateNote)
	remove(contract.OpAssetNotesDelete, core.DeleteNote)
	bind(contract.OpAssetNotesToDefect, func(r *Req[contract.IDParams, none, none]) (contract.AssetNoteToDefectResponse, error) {
		out, err := core.NoteToDefect(r.Ctx, r.Params.ID)
		if err == nil {
			core.NotifyNewDefect(r.Context(), r.Ctx, out.Defect.ID, out.Defect.Title)
		}
		return out, err
	})
}
