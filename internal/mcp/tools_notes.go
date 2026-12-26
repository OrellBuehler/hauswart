package mcp

import (
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// Notes of an asset.

func noteRow(n contract.AssetNote) row {
	var resolvedAt any
	if n.ResolvedAt != nil {
		resolvedAt = n.ResolvedAt.ISO()
	}
	return row{
		{"id", n.ID},
		{"asset", n.AssetName},
		{"text", n.Body},
		{"status", n.Status},
		{"addedBy", n.CreatedByName},
		{"addedAt", n.CreatedAt.ISO()},
		{"resolvedBy", n.ResolvedByName},
		{"resolvedAt", resolvedAt},
		{"serviceLogId", n.ServiceLogID},
		{"defectId", n.DefectID},
	}
}

func firstLine(text string) string {
	line, _, _ := strings.Cut(text, "\n")
	return line
}

var addAssetNote = &tool{
	name:        "add_asset_note",
	title:       "Note an issue on an asset",
	description: "Writes down a small issue to mention at the next service appointment, such as 'brakes squeak' or 'dishwasher leaves film on glasses'. asset is the id or name of the device, plant or vehicle; text is the issue in a sentence or two (at most 2000 characters). The note stays open until a service log entry addresses it or somebody resolves it. For a problem that needs a deadline or a claim report a defect instead.",
	mode:        creating,
	input: fields{
		{"asset", str().desc("Asset id, name or (vehicles) plate")},
		{"text", str().trim().desc("Markdown")},
	},
	run: handle(func(s *session, in struct {
		Asset string `json:"asset"`
		Text  string `json:"text"`
	}) (result, error) {
		asset, err := s.resolveAsset(in.Asset)
		if err != nil {
			return result{}, err
		}
		note, err := send(s, contract.OpAssetNotesCreate, body{"body": in.Text}, asset.ID)
		if err != nil {
			return result{}, err
		}
		return result{summary: "Noted on " + asset.Name + ": " + firstLine(note.Body), data: noteRow(note)}, nil
	}),
}

var listAssetNotes = &tool{
	name:        "list_asset_notes",
	title:       "List the notes of an asset",
	description: "The issues noted on one asset to mention at its next appointment, newest first. status: open (default), resolved or all. A resolved note says who resolved it and, if a service log entry addressed it or it became a defect, which. The open count of the asset of a task shows as openNotes in list_tasks, get_task and list_upcoming.",
	mode:        reading,
	input: fields{
		{"asset", str().desc("Asset id, name or (vehicles) plate")},
		{"status", enum(contract.AssetNoteStatusFilters...).def("open")},
		{"limit", integer().def(50)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Asset  string  `json:"asset"`
		Status string  `json:"status"`
		Limit  int64   `json:"limit"`
		Cursor *string `json:"cursor"`
	}) (result, error) {
		asset, err := s.resolveAsset(in.Asset)
		if err != nil {
			return result{}, err
		}
		page, err := get(s, contract.OpAssetNotesList, query{"status": in.Status, "cursor": in.Cursor, "limit": in.Limit}, asset.ID)
		if err != nil {
			return result{}, err
		}
		noun := "note"
		if in.Status != "all" {
			noun = in.Status + " note"
		}
		return result{
			summary: plural(len(page.Items), noun) + " on " + asset.Name + "." + moreHint(page.NextCursor),
			data:    row{{"notes", rows(page.Items, noteRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var resolveAssetNote = &tool{
	name:        "resolve_asset_note",
	title:       "Resolve a note",
	description: "Marks a note as resolved, as the token's user, once the issue was dealt with or is no longer a concern. Resolving a resolved note changes nothing. To record the work that fixed it, log it with add_service_log or complete the service task in the app, which resolve the notes they name.",
	mode:        updating,
	input:       fields{{"id", str().desc("Note id, from list_asset_notes")}},
	run: handle(func(s *session, in struct {
		ID string `json:"id"`
	}) (result, error) {
		note, err := send(s, contract.OpAssetNotesUpdate, body{"status": "resolved"}, in.ID)
		if err != nil {
			return result{}, err
		}
		return result{summary: "Resolved on " + note.AssetName + ": " + firstLine(note.Body), data: noteRow(note)}, nil
	}),
}
