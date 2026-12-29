package core

import (
	"strings"
	"unicode/utf8"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// activityCut is how much of a text a list shows, activityLead how much of that is before the change.
	activityCut  = 400
	activityLead = 60
)

type activityRecord struct {
	row.ActivityLog
	ActorName *string
	Related   int64
	Rowid     int64
}

type activityCursor struct {
	T int64 `json:"t"`
	R int64 `json:"r"`
}

// activityFilter is the conditions of a query for the rows of the log under an alias. What is somebody's own is only for them.
func activityFilter(c *app.Ctx, alias string, q contract.ListActivityQuery) (string, []any) {
	var f db.Filter
	add := func(condition string, args ...any) { f.Add(strings.ReplaceAll(condition, "@", alias+"."), args...) }
	add("@private_to_user_id IS NULL OR @private_to_user_id = ?", c.User.ID)
	if filled(q.BatchID) != nil {
		add("@batch_id = ?", *q.BatchID)
	}
	if filled(q.Area) != nil {
		var kinds []string
		for _, t := range activityTables {
			if t.entity != "" && t.area == *q.Area {
				kinds = append(kinds, t.entity)
			}
		}
		// What has no area of its own is in that of what it is on.
		add("@entity_type IN (?) OR @parent_type IN (?) AND @entity_type IN (?)", db.In(kinds), db.In(kinds),
			db.In([]string{contract.ActivityEntityTypeComment, contract.ActivityEntityTypeAttachment, contract.ActivityEntityTypeDocumentLink}))
	}
	switch {
	case filled(q.EntityID) != nil && filled(q.EntityType) != nil:
		add("@entity_type = ? AND @entity_id = ? OR @parent_type = ? AND @parent_id = ?", *q.EntityType, *q.EntityID, *q.EntityType, *q.EntityID)
	case filled(q.EntityID) != nil:
		add("@entity_id = ? OR @parent_id = ?", *q.EntityID, *q.EntityID)
	case filled(q.EntityType) != nil:
		add("@entity_type = ?", *q.EntityType)
	}
	if filled(q.ActorID) != nil {
		add("@actor_user_id = ?", *q.ActorID)
	}
	if filled(q.Source) != nil {
		add("@source = ?", *q.Source)
	}
	if filled(q.Action) != nil {
		add("@action = ?", *q.Action)
	}
	if filled(q.From) != nil {
		add("@created_at >= ?", dates.ZonedInstant(*q.From, "00:00", config.TimeZone()))
	}
	if filled(q.To) != nil {
		add("@created_at < ?", dates.ZonedInstant(dates.AddDays(*q.To, 1), "00:00", config.TimeZone()))
	}
	if filled(q.Q) != nil {
		add(`lower(@title) LIKE ? ESCAPE '\' OR lower(@parent_title) LIKE ? ESCAPE '\'`, likePattern(*q.Q), likePattern(*q.Q))
	}
	return f.Where(), f.Args
}

func queryActivity(c *app.Ctx, rest string, args ...any) ([]activityRecord, error) {
	return db.Query[activityRecord](c.DB, "SELECT "+row.ActivityLogTable.Cols("a")+`, coalesce(u.display_name, u.username),
		(SELECT count(*) - 1 FROM activity_log b WHERE b.batch_id = a.batch_id AND (b.private_to_user_id IS NULL OR b.private_to_user_id = ?)),
		a.rowid FROM activity_log a LEFT JOIN users u ON u.id = a.actor_user_id `+rest, append([]any{c.User.ID}, args...)...)
}

// ListActivity is newest first, and an action once: by the first of its rows that fits. The rows of one action are in their order.
func ListActivity(c *app.Ctx, q contract.ListActivityQuery) (contract.Page[contract.ActivityEntry], error) {
	var out contract.Page[contract.ActivityEntry]
	where, args := activityFilter(c, "a", q)
	order, beyond := "DESC", "<"
	if filled(q.BatchID) != nil {
		order, beyond = "ASC", ">"
	} else {
		first, more := activityFilter(c, "f", q)
		where += " AND NOT EXISTS (SELECT 1 FROM activity_log f " + first + " AND f.batch_id = a.batch_id AND f.seq < a.seq)"
		args = append(args, more...)
	}
	if filled(q.Cursor) != nil {
		at, err := app.DecodeCursor[activityCursor](*q.Cursor)
		if err != nil {
			return out, err
		}
		where += " AND (a.created_at " + beyond + " ? OR a.created_at = ? AND a.rowid " + beyond + " ?)"
		args = append(args, at.T, at.T, at.R)
	}
	records, err := queryActivity(c, where+" ORDER BY a.created_at "+order+", a.rowid "+order+" LIMIT ?", append(args, q.Limit+1)...)
	if err != nil {
		return out, err
	}
	records, out.NextCursor = app.PageOf(records, q.Limit, func(r activityRecord) any {
		return activityCursor{int64(r.CreatedAt), r.Rowid}
	})
	out.Items, err = wireActivity(c, records)
	for i := range out.Items {
		for j := range out.Items[i].Changes {
			cutChange(&out.Items[i].Changes[j])
		}
	}
	return out, err
}

// GetActivity is one entry, its texts in full.
func GetActivity(c *app.Ctx, id string) (contract.ActivityEntry, error) {
	records, err := queryActivity(c, "WHERE a.id = ? AND (a.private_to_user_id IS NULL OR a.private_to_user_id = ?)", id, c.User.ID)
	if err != nil || len(records) == 0 {
		return contract.ActivityEntry{}, orNotFound(err, "Activity entry")
	}
	entries, err := wireActivity(c, records)
	if err != nil {
		return contract.ActivityEntry{}, err
	}
	return entries[0], nil
}

func wireActivity(c *app.Ctx, records []activityRecord) ([]contract.ActivityEntry, error) {
	links, err := activityLinks(c, records)
	if err != nil {
		return nil, err
	}
	return mapSlice(records, func(r activityRecord) contract.ActivityEntry {
		e := wire[contract.ActivityEntry](r.ActivityLog, "At", "Actor", "TokenName", "Parent", "URL", "Related", "OnlyYou")
		e.At, e.Related, e.OnlyYou = r.CreatedAt, r.Related, r.PrivateToUserID != nil
		if r.ActorUserID != nil {
			e.Actor = &contract.ActivityEntryActor{ID: *r.ActorUserID, DisplayName: or(r.ActorName, "")}
			if *r.ActorUserID == c.User.ID {
				e.TokenName = r.TokenName
			}
		}
		link, exists := links[[2]string{r.EntityType, r.EntityID}]
		if r.ParentType != nil {
			e.Parent = &contract.ActivityEntryParent{EntityType: *r.ParentType, EntityID: or(r.ParentID, ""), Title: r.ParentTitle}
			if exists && link == "" {
				link = links[[2]string{*r.ParentType, or(r.ParentID, "")}]
			}
		}
		e.URL = filled(&link)
		return e
	}), nil
}

// activityLinks are the pages of what still exists, "" for what is shown on the page of its parent.
func activityLinks(c *app.Ctx, records []activityRecord) (map[[2]string]string, error) {
	ids := map[string][]string{}
	for _, r := range records {
		ids[r.EntityType] = append(ids[r.EntityType], r.EntityID)
		if r.ParentType != nil {
			ids[*r.ParentType] = append(ids[*r.ParentType], or(r.ParentID, ""))
		}
	}
	out := map[[2]string]string{}
	for kind, wanted := range ids {
		table := activityEntities[kind]
		url := activityTables[table].url
		if url == "" {
			url = "''"
		}
		found, err := db.Query[struct {
			ID  string
			URL *string
		}](c.DB, "SELECT id, "+url+` FROM "`+table+`" WHERE id IN (?)`, db.In(distinct(wanted)))
		if err != nil {
			return nil, err
		}
		for _, f := range found {
			out[[2]string{kind, f.ID}] = or(f.URL, "")
		}
	}
	return out, nil
}

// cutChange shortens long texts to the part around the first difference.
func cutChange(change *contract.ActivityChange) {
	if change.Type != contract.ActivityValueTypeText && change.Type != contract.ActivityValueTypeJSON {
		return
	}
	from := 0
	if len(change.Before) == 1 && len(change.After) == 1 {
		from = max(0, commonPrefix(change.Before[0].Value, change.After[0].Value)-activityLead)
	}
	for _, side := range [][]contract.ActivityValue{change.Before, change.After} {
		for i := range side {
			if text := side[i].Value; len(text) > activityCut {
				side[i].Value = excerpt(text, from)
				change.Cut = true
			}
		}
	}
}

func commonPrefix(a, b string) int {
	n := min(len(a), len(b))
	for i := range n {
		if a[i] != b[i] {
			return i
		}
	}
	return n
}

// excerpt is a piece of a text from about a byte on, with an ellipsis where something is left out.
func excerpt(text string, from int) string {
	start := min(from, max(0, len(text)-activityCut))
	end := min(len(text), start+activityCut)
	for start > 0 && !utf8.RuneStart(text[start]) {
		start--
	}
	for end < len(text) && !utf8.RuneStart(text[end]) {
		end--
	}
	out := text[start:end]
	if start > 0 {
		out = "…" + out
	}
	if end < len(text) {
		out += "…"
	}
	return out
}
