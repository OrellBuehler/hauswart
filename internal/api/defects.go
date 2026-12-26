package api

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpDefectsList, core.ListDefects)
	create(contract.OpDefectsCreate, core.CreateDefect)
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
	get(contract.OpAssetNotesToDefect, core.NoteToDefect)
}
