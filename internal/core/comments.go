package core

import (
	"context"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Viewer is who reads or writes comments: they are shared, but only their author edits them.
type Viewer struct {
	ID    string
	Admin bool
}

func viewerOf(c *app.Ctx) Viewer { return Viewer{ID: c.User.ID, Admin: c.User.Role == "admin"} }

// commentable is a kind of entity that can be commented on: its table and, as SQL over its row, the title and the link
// that notifications show.
type commentable struct{ table, title, url string }

var commentables = map[string]commentable{
	"task":             {"tasks", "title", "'/tasks/' || id"},
	"defect":           {"defects", "'#' || number || ' ' || title", "'/defects/' || id"},
	"asset":            {"assets", "name", "'/assets/' || id"},
	"asset_hint":       {"asset_hints", "title", "'/assets/' || asset_id"},
	"room":             {"rooms", "name", "'/rooms/' || id"},
	"part":             {"parts", "name", "'/parts/' || id"},
	"contact":          {"contacts", "name", "'/contacts/' || id"},
	"service_log":      {"service_log", "title", "'/assets/' || asset_id"},
	"doc_page":         {"doc_pages", "title", "'/docs/' || slug"},
	"cost":             {"cost_entries", "title", "'/costs/' || id"},
	"insurance_policy": {"insurance_policies", "title", "'/insurance/' || id"},
	"appointment":      {"appointments", "title", "'/appointments/' || id"},
}

type commentSubject struct{ Title, URL string }

// commentSubjectOf is the entity commented on; a 404 when the type is unknown or the id is gone.
func commentSubjectOf(c *app.Ctx, entityType, id string) (commentSubject, error) {
	kind, known := commentables[entityType]
	if !known {
		return commentSubject{}, app.NotFound("Entity")
	}
	subject, err := db.QueryOne[commentSubject](c.DB, "SELECT "+kind.title+", "+kind.url+" FROM "+kind.table+" WHERE id = ?", id)
	if err != nil || subject == nil {
		return commentSubject{}, orNotFound(err, "Entity")
	}
	return *subject, nil
}

type commentRecord struct {
	row.Comment
	AuthorName *string
	Rowid      int64
}

func queryComments(c *app.Ctx, rest string, args ...any) ([]commentRecord, error) {
	return db.Query[commentRecord](c.DB, "SELECT "+row.CommentTable.Cols("c")+", coalesce(u.display_name, u.username), c.rowid"+
		" FROM comments c LEFT JOIN users u ON u.id = c.user_id "+rest, args...)
}

func findComment(c *app.Ctx, id string) (commentRecord, error) {
	records, err := queryComments(c, "WHERE c.id = ?", id)
	if err != nil || len(records) == 0 {
		return commentRecord{}, orNotFound(err, "Comment")
	}
	return records[0], nil
}

// commentHTML is the stored rendering, or for a row from before the column existed a fresh one, stored for the next read
// without touching updated_at, as long as the row is still as it was read.
func commentHTML(c *app.Ctx, r row.Comment) (string, error) {
	if r.DeletedAt != nil {
		return "", nil
	}
	if r.BodyHTML != nil {
		return *r.BodyHTML, nil
	}
	html := renderNote(r.BodyMd)
	_, err := db.Update[row.Comment](c.DB, db.Set{"body_html": html, "updated_at": r.UpdatedAt},
		"WHERE id = ? AND body_html IS NULL AND deleted_at IS NULL AND body_md = ?", r.ID, r.BodyMd)
	return html, err
}

func wireComments(c *app.Ctx, viewer Viewer, records []commentRecord) ([]contract.Comment, error) {
	out := make([]contract.Comment, len(records))
	for i, r := range records {
		html, err := commentHTML(c, r.Comment)
		if err != nil {
			return nil, err
		}
		deleted := r.DeletedAt != nil
		isAuthor := r.UserID != nil && *r.UserID == viewer.ID
		out[i] = wire[contract.Comment](r.Comment, "Author", "Deleted", "CanEdit", "CanDelete")
		out[i].BodyHTML, out[i].Deleted = &html, deleted
		out[i].CanEdit = isAuthor && !deleted
		out[i].CanDelete = (isAuthor || viewer.Admin) && !deleted
		if deleted {
			out[i].BodyMd = ""
		}
		if r.UserID != nil {
			out[i].Author = &contract.CommentAuthor{ID: *r.UserID, DisplayName: or(r.AuthorName, "")}
		}
	}
	return out, nil
}

func readComment(c *app.Ctx, id string) (contract.Comment, error) {
	record, err := findComment(c, id)
	if err != nil {
		return contract.Comment{}, err
	}
	out, err := wireComments(c, viewerOf(c), []commentRecord{record})
	if err != nil {
		return contract.Comment{}, err
	}
	return out[0], nil
}

type commentCursor struct {
	T int64 `json:"t"`
	R int64 `json:"r"`
}

// ListComments is oldest first, deleted comments included (empty).
func ListComments(c *app.Ctx, q contract.ListCommentsQuery) (contract.Page[contract.Comment], error) {
	var out contract.Page[contract.Comment]
	if _, err := commentSubjectOf(c, q.EntityType, q.EntityID); err != nil {
		return out, err
	}
	var f db.Filter
	f.Add("c.entity_type = ? AND c.entity_id = ?", q.EntityType, q.EntityID)
	if filled(q.Cursor) != nil {
		at, err := app.DecodeCursor[commentCursor](*q.Cursor)
		if err != nil {
			return out, err
		}
		f.Add("c.created_at > ? OR (c.created_at = ? AND c.rowid > ?)", at.T, at.T, at.R)
	}
	records, err := queryComments(c, f.Where()+" ORDER BY c.created_at, c.rowid LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return out, err
	}
	records, out.NextCursor = app.PageOf(records, q.Limit, func(r commentRecord) any {
		return commentCursor{int64(r.CreatedAt), r.Rowid}
	})
	out.Items, err = wireComments(c, viewerOf(c), records)
	return out, err
}

// allCommentsOf is every comment of one entity, oldest first (for timelines and exports).
func allCommentsOf(c *app.Ctx, viewer Viewer, entityType, entityID string) ([]contract.Comment, error) {
	records, err := queryComments(c, "WHERE c.entity_type = ? AND c.entity_id = ? ORDER BY c.created_at, c.rowid", entityType, entityID)
	if err != nil {
		return nil, err
	}
	return wireComments(c, viewer, records)
}

func CreateComment(ctx context.Context, c *app.Ctx, body contract.CreateCommentRequest) (contract.Comment, error) {
	var none contract.Comment
	// An unknown entity is a 404 before a rendering is spent on it.
	if _, err := commentSubjectOf(c, body.EntityType, body.EntityID); err != nil {
		return none, err
	}
	html := renderNote(body.BodyMd)
	var subject commentSubject
	var created row.Comment
	err := c.Tx(func() (err error) {
		// Looked up again: the entity may have been deleted (with its comments) while the text was rendered.
		if subject, err = commentSubjectOf(c, body.EntityType, body.EntityID); err != nil {
			return err
		}
		created, err = db.Insert[row.Comment](c.DB, db.Set{"entity_type": body.EntityType, "entity_id": body.EntityID,
			"user_id": c.User.ID, "body_md": body.BodyMd, "body_html": html, "created_at": c.Instant()})
		return err
	})
	if err != nil {
		return none, err
	}
	out, err := readComment(c, created.ID)
	if err != nil {
		return none, err
	}
	return out, notifyAboutComment(ctx, c, out, subject)
}

// commentAudience is who is involved in an entity, nil for every household member.
func commentAudience(c *app.Ctx, entityType, entityID string) ([]string, error) {
	if entityType != "task" {
		return nil, nil
	}
	task, err := db.Get[row.Task](c.DB, entityID)
	switch {
	case err != nil || task == nil:
		return nil, err
	case task.AssignMode == "fixed" && len(task.AssigneeUserIDs) > 0:
		return task.AssigneeUserIDs, nil
	case task.AssignMode == "rotate" && len(task.RotationOrder) > 0:
		return task.RotationOrder, nil
	}
	return nil, nil
}

func notifyAboutComment(ctx context.Context, c *app.Ctx, comment contract.Comment, subject commentSubject) error {
	everyone, err := db.Query[Recipient](c.DB, "SELECT id, locale FROM users")
	if err != nil {
		return err
	}
	involved, err := commentAudience(c, comment.EntityType, comment.EntityID)
	if err != nil {
		return err
	}
	var taskID *string
	if comment.EntityType == "task" {
		taskID = &comment.EntityID
	}
	params := map[string]any{"author": comment.Author.DisplayName, "title": subject.Title}
	for _, person := range everyone {
		if person.ID == c.User.ID || involved != nil && !slices.Contains(involved, person.ID) {
			continue
		}
		n, err := createNotification(c, NewNotification{
			UserID: &person.ID, Kind: "comment", TaskID: taskID, DedupeKey: "comment:" + comment.ID + ":" + person.ID,
			TitleKey: "notification_comment", Params: params, URL: &subject.URL,
		})
		if err != nil {
			return err
		}
		if n == nil {
			continue
		}
		if err := deliverToChannels(ctx, c, DeliverableNotification{
			ID: n.ID, UserID: n.UserID, Kind: n.Kind, TaskID: n.TaskID, TitleKey: n.TitleKey, Params: params, URL: n.URL,
			CreatedAt: n.CreatedAt,
		}, []Recipient{person}); err != nil {
			return err
		}
	}
	return nil
}

func UpdateComment(c *app.Ctx, id string, body contract.UpdateCommentRequest) (contract.Comment, error) {
	const deleted = "A deleted comment cannot be edited"
	var none contract.Comment
	current, err := findComment(c, id)
	if err != nil {
		return none, err
	}
	if current.UserID == nil || *current.UserID != c.User.ID {
		return none, app.Forbidden("Only the author may edit a comment")
	}
	if current.DeletedAt != nil {
		return none, app.Conflict(deleted)
	}
	// Body and HTML change together, and not for a comment that was deleted meanwhile.
	written, err := db.Update[row.Comment](c.DB, db.Set{"body_md": body.BodyMd, "body_html": renderNote(body.BodyMd),
		"edited_at": c.Instant()}, "WHERE id = ? AND deleted_at IS NULL", id)
	if err != nil {
		return none, err
	}
	if len(written) == 0 {
		return none, app.Conflict(deleted)
	}
	return readComment(c, id)
}

// DeleteComment keeps the row, so the thread keeps its order, and erases the text. Twice is fine.
func DeleteComment(c *app.Ctx, id string) error {
	current, err := findComment(c, id)
	if err != nil {
		return err
	}
	if viewer := viewerOf(c); (current.UserID == nil || *current.UserID != viewer.ID) && !viewer.Admin {
		return app.Forbidden("Only the author or an administrator may delete a comment")
	}
	if current.DeletedAt != nil {
		return nil
	}
	_, err = db.Update[row.Comment](c.DB, db.Set{"deleted_at": c.Instant(), "body_md": "", "body_html": ""}, "WHERE id = ?", id)
	return err
}
