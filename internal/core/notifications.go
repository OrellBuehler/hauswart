package core

import (
	"encoding/json/v2"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

type NewNotification struct {
	UserID    *string
	Kind      string
	TaskID    *string
	DedupeKey string
	TitleKey  string
	Params    map[string]any
	URL       *string
}

// Rows the caller may see: their own and the household's.
const visibleNotification = "(user_id = ? OR user_id IS NULL)"

// createNotification is nil when the dedupe key was used before.
func createNotification(c *app.Ctx, n NewNotification) (*row.Notification, error) {
	params := n.Params
	if params == nil {
		params = map[string]any{}
	}
	return db.InsertOr[row.Notification](c.DB, db.Set{
		"user_id": n.UserID, "kind": n.Kind, "task_id": n.TaskID, "dedupe_key": n.DedupeKey, "title_key": n.TitleKey,
		"params_json": params, "url": n.URL, "created_at": c.Instant(),
	}, "ON CONFLICT(dedupe_key) DO NOTHING")
}

func wireNotification(n row.Notification) (contract.Notification, error) {
	out := wire[contract.Notification](n, "Params")
	err := json.Unmarshal(n.Params, &out.Params)
	return out, err
}

type notificationCursor struct {
	T  int64  `json:"t"`
	ID string `json:"id"`
}

// ListNotifications is newest first, read or not, so a row keeps its place when it is marked read.
func ListNotifications(c *app.Ctx, q contract.ListNotificationsQuery) (out contract.Page[contract.Notification], err error) {
	var f db.Filter
	f.Add(visibleNotification, c.User.ID)
	if q.Unread != nil && *q.Unread {
		f.Add("read_at IS NULL")
	}
	if cursor := filled(q.Cursor); cursor != nil {
		at, err := app.DecodeCursor[notificationCursor](*cursor)
		if err != nil {
			return out, err
		}
		f.Add("created_at < ? OR (created_at = ? AND id < ?)", at.T, at.T, at.ID)
	}
	rows, err := db.List[row.Notification](c.DB, f.Where()+" ORDER BY created_at DESC, id DESC LIMIT ?", append(f.Args, q.Limit+1)...)
	if err != nil {
		return out, err
	}
	rows, out.NextCursor = app.PageOf(rows, q.Limit, func(n row.Notification) any {
		return notificationCursor{int64(n.CreatedAt), n.ID}
	})
	out.Items = make([]contract.Notification, len(rows))
	for i, n := range rows {
		if out.Items[i], err = wireNotification(n); err != nil {
			return out, err
		}
	}
	return out, nil
}

func UnreadCount(c *app.Ctx) (int64, error) {
	return db.Count[row.Notification](c.DB, "WHERE "+visibleNotification+" AND read_at IS NULL", c.User.ID)
}

// MarkRead keeps the first time; somebody else's notification is a 404.
func MarkRead(c *app.Ctx, id string) (out contract.Notification, err error) {
	var found *row.Notification
	err = c.Tx(func() error {
		found, err = db.Find[row.Notification](c.DB, "WHERE id = ? AND "+visibleNotification, id, c.User.ID)
		if err != nil || found == nil {
			return orNotFound(err, "Notification")
		}
		if found.ReadAt == nil {
			found, err = db.UpdateOne[row.Notification](c.DB, db.Set{"read_at": c.Instant()}, "WHERE id = ?", id)
		}
		return err
	})
	if err != nil {
		return out, err
	}
	return wireNotification(*found)
}

// MarkAllRead answers how many were unread.
func MarkAllRead(c *app.Ctx) (int64, error) {
	rows, err := db.Update[row.Notification](c.DB, db.Set{"read_at": c.Instant()},
		"WHERE "+visibleNotification+" AND read_at IS NULL", c.User.ID)
	return int64(len(rows)), err
}
