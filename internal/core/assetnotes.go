package core

import (
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const (
	noteOpen     = "open"
	noteResolved = "resolved"
)

// openNoteCountSQL is a subquery for a select list: how many open notes the asset whose id column is given has.
func openNoteCountSQL(assetIDColumn string) string {
	return "(SELECT count(*) FROM asset_notes WHERE asset_notes.asset_id = " + assetIDColumn + " AND asset_notes.status = 'open')"
}

// assertNotesOfAsset: the notes a service log entry says it addressed exist and are the asset's, else a 400 on the
// field. It answers their ids once each.
func assertNotesOfAsset(c *app.Ctx, assetID string, noteIDs []string, field string) ([]string, error) {
	ids := distinct(noteIDs)
	if len(ids) == 0 {
		return ids, nil
	}
	found, err := db.Count[row.AssetNote](c.DB, "WHERE asset_id = ? AND id IN (?)", assetID, db.In(ids))
	if err == nil && found < int64(len(ids)) {
		err = app.InvalidField(field, "Every note must exist and belong to the asset")
	}
	return ids, err
}

// resolveNotes marks the open ones as resolved by the service log entry; repeating it changes nothing.
func resolveNotes(c *app.Ctx, noteIDs []string, serviceLogID string, userID *string) error {
	if len(noteIDs) == 0 {
		return nil
	}
	_, err := db.Update[row.AssetNote](c.DB, db.Set{
		"status": noteResolved, "resolved_at": c.Instant(), "resolved_by": userID, "service_log_id": serviceLogID,
		"updated_at": c.Instant(),
	}, "WHERE id IN (?) AND status = ?", db.In(noteIDs), noteOpen)
	return err
}

// reopenNotesOf opens the notes again that these service log entries had resolved. One that was turned into a defect in
// the meantime stays resolved: the defect carries the issue on.
func reopenNotesOf(c *app.Ctx, serviceLogIDs []string) error {
	if len(serviceLogIDs) == 0 {
		return nil
	}
	_, err := db.Update[row.AssetNote](c.DB, db.Set{
		"status": noteOpen, "resolved_at": nil, "resolved_by": nil, "service_log_id": nil, "updated_at": c.Instant(),
	}, "WHERE service_log_id IN (?) AND defect_id IS NULL", db.In(serviceLogIDs))
	return err
}

// Undoing a completion that wrote a service log entry reopens the notes that entry resolved.
func init() {
	OnCompletionRevoked.On(func(c *app.Ctx, revoked CompletionRevoked) error {
		entries, err := db.Query[string](c.DB, "SELECT id FROM service_log WHERE completion_id = ?", revoked.Completion.ID)
		if err != nil {
			return err
		}
		return reopenNotesOf(c, entries)
	})
}

func queryNotes(c *app.Ctx, rest string, args ...any) ([]contract.AssetNote, error) {
	type joined struct {
		row.AssetNote
		AssetName      string
		CreatedByName  *string
		ResolvedByName *string
	}
	rows, err := db.Query[joined](c.DB, "SELECT "+row.AssetNoteTable.Cols("n")+`, a.name,
		coalesce(author.display_name, author.username), coalesce(resolver.display_name, resolver.username)
		FROM asset_notes n JOIN assets a ON a.id = n.asset_id
		LEFT JOIN users author ON author.id = n.created_by LEFT JOIN users resolver ON resolver.id = n.resolved_by `+rest, args...)
	return mapSlice(rows, func(j joined) contract.AssetNote {
		n := wire[contract.AssetNote](j.AssetNote, "AssetName", "BodyHTML", "CreatedByName", "ResolvedByName")
		n.AssetName, n.CreatedByName, n.ResolvedByName = j.AssetName, j.CreatedByName, j.ResolvedByName
		return n
	}), err
}

func getNote(c *app.Ctx, id string) (contract.AssetNote, error) {
	found, err := queryNotes(c, "WHERE n.id = ?", id)
	if err != nil || len(found) == 0 {
		return contract.AssetNote{}, orNotFound(err, "Note")
	}
	return found[0], nil
}

// listNotes is newest first; the status `all` lists open and resolved notes.
func listNotes(c *app.Ctx, assetID string, q contract.ListAssetNotesQuery) (contract.Page[contract.AssetNote], error) {
	var none contract.Page[contract.AssetNote]
	if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
		return none, err
	}
	var f db.Filter
	f.Add("n.asset_id = ?", assetID)
	if q.Status != "all" {
		f.Add("n.status = ?", q.Status)
	}
	notes, err := queryNotes(c, f.Where()+" ORDER BY n.created_at DESC, n.rowid DESC", f.Args...)
	if err != nil {
		return none, err
	}
	return app.Paginate(notes, q.Cursor, q.Limit)
}

func createNote(c *app.Ctx, assetID string, in contract.CreateAssetNoteRequest, createdBy *string) (contract.AssetNote, error) {
	var none contract.AssetNote
	if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
		return none, err
	}
	inserted, err := db.Insert[row.AssetNote](c.DB, db.Set{
		"asset_id": assetID, "body": in.Body, "created_by": createdBy, "created_at": c.Instant(), "updated_at": c.Instant(),
	})
	if err != nil {
		return none, err
	}
	return getNote(c, inserted.ID)
}

// updateNote: resolving records who and when; reopening clears that and forgets the service log entry that had addressed
// the issue. Asking for the status a note already has changes nothing.
func updateNote(c *app.Ctx, id string, patch contract.UpdateAssetNoteRequest, userID *string) (contract.AssetNote, error) {
	current, err := getNote(c, id)
	if err != nil {
		return current, err
	}
	set := db.Set{"updated_at": c.Instant()}
	if patch.Body != nil {
		set["body"] = *patch.Body
	}
	switch status := or(patch.Status, ""); {
	case status == noteResolved && current.Status == noteOpen:
		set["status"], set["resolved_at"], set["resolved_by"] = noteResolved, c.Instant(), userID
	case status == noteOpen && current.Status == noteResolved:
		set["status"], set["resolved_at"], set["resolved_by"], set["service_log_id"] = noteOpen, nil, nil, nil
	}
	if _, err := db.Update[row.AssetNote](c.DB, set, "WHERE id = ?", id); err != nil {
		return current, err
	}
	return getNote(c, id)
}

func withNoteBody(n contract.AssetNote, err error) (contract.AssetNote, error) {
	if err == nil {
		n.BodyHTML = noteHTML(&n.Body)
	}
	return n, err
}

func ListNotes(c *app.Ctx, assetID string, q contract.ListAssetNotesQuery) (contract.Page[contract.AssetNote], error) {
	page, err := listNotes(c, assetID, q)
	for i := range page.Items {
		page.Items[i].BodyHTML = noteHTML(&page.Items[i].Body)
	}
	return page, err
}

func CreateNote(c *app.Ctx, assetID string, in contract.CreateAssetNoteRequest) (contract.AssetNote, error) {
	return withNoteBody(createNote(c, assetID, in, c.UserID()))
}

func UpdateNote(c *app.Ctx, id string, patch contract.UpdateAssetNoteRequest) (contract.AssetNote, error) {
	return withNoteBody(updateNote(c, id, patch, c.UserID()))
}

// DeleteNote removes the note with its attachments (the photos of the issue).
func DeleteNote(c *app.Ctx, id string) error {
	if err := deleteByID[row.AssetNote](c, id, "Note"); err != nil {
		return err
	}
	return removeOwnedAttachments(c, "asset_note", id)
}

const defectTitleLength = 200

// titleOfNote is the first line of the note that says something, cut to the length of a defect title.
func titleOfNote(body string) string {
	for line := range strings.SplitSeq(body, "\n") {
		if line = js.Trim(line); line != "" {
			if js.Len(line) > defectTitleLength {
				return js.Cut(line, defectTitleLength-1) + "…"
			}
			return line
		}
	}
	return ""
}

// noteToDefect turns a note into a defect on its asset (title from the first line, discovered the day it was written)
// and marks it resolved with a link to it. The defect gets no deadline: a note is something to mention to a mechanic or
// installer, not a claim against the builder, so the handover deadline is not assumed.
func noteToDefect(c *app.Ctx, id string, userID *string) (out contract.AssetNoteToDefectResponse, err error) {
	err = c.Tx(func() error {
		note, err := getNote(c, id)
		if err != nil {
			return err
		}
		if note.DefectID != nil {
			return app.Conflict("The note was already turned into a defect")
		}
		defectID, err := insertDefect(c, contract.CreateDefectRequest{
			Title: titleOfNote(note.Body), DescriptionMd: note.Body, Severity: "medium", AssetID: some(note.AssetID),
			DiscoveredOn: ptr(config.Today(int64(note.CreatedAt))), DeadlineDate: schema.Maybe[string](nil),
		}, userID)
		if err != nil {
			return err
		}
		set := db.Set{"defect_id": defectID, "updated_at": c.Instant()}
		if note.Status == noteOpen {
			set["status"], set["resolved_at"], set["resolved_by"] = noteResolved, c.Instant(), userID
		}
		if _, err := db.Update[row.AssetNote](c.DB, set, "WHERE id = ?", id); err != nil {
			return err
		}
		if out.Note, err = getNote(c, id); err != nil {
			return err
		}
		out.Defect, err = GetDefect(c, defectID)
		return err
	})
	return out, err
}

func NoteToDefect(c *app.Ctx, id string) (contract.AssetNoteToDefectResponse, error) {
	out, err := noteToDefect(c, id, c.UserID())
	if err == nil {
		out.Note.BodyHTML = noteHTML(&out.Note.Body)
	}
	return out, err
}
