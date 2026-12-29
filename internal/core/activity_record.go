package core

import (
	"cmp"
	"encoding/json/v2"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	activityTitleMax = 200
	// activityTextMax is far more than any field takes but a page.
	activityTextMax = 60_000
)

// RecordActivity makes the database keep the activity log. No service has to do anything for it: what a transaction
// changed is seen by SQLite (db.Watch), and activityTables says what of it is worth telling.
func RecordActivity(d *db.DB) error {
	tables := make([]string, 0, len(activityTables))
	for name := range activityTables {
		tables = append(tables, name)
	}
	return d.Watch(tables, recordActivity)
}

// activityRecorder turns the changes of one transaction into entries.
type activityRecorder struct {
	s *db.Session
	// rows are the rows the transaction touched, as they are now or were last.
	rows    map[activityRef]db.Values
	entries map[activityRef]*activityDraft
	order   []*activityDraft
	items   map[activityRef]map[string]*itemChange
	itemsOf []activityRef
}

// activityRef is a row by its table and id.
type activityRef struct{ table, id string }

type activityDraft struct {
	ref      activityRef
	old, new db.Values
	action   string
	changes  []contract.ActivityChange
	parent   *activityRef
}

// itemChange is what a list of a record lost and gained.
type itemChange struct {
	kind          string
	before, after []contract.ActivityValue
	// The same as whole rows, for a change that the values do not show.
	rowsBefore, rowsAfter []string
}

func recordActivity(s *db.Session, changes []db.Change) error {
	r := &activityRecorder{s: s, rows: map[activityRef]db.Values{}, entries: map[activityRef]*activityDraft{},
		items: map[activityRef]map[string]*itemChange{}}
	for _, ch := range changes {
		if id := columnText(latest(ch), "id"); id != "" {
			r.rows[activityRef{ch.Table, id}] = latest(ch)
		}
	}
	for _, ch := range changes {
		if activityTables[ch.Table].entity == "" {
			continue
		}
		d := r.draft(activityRef{ch.Table, columnText(latest(ch), "id")})
		if d.action == "" {
			d.action, d.old = contract.ActivityActionUpdated, ch.Old
			if ch.Old == nil {
				d.action = contract.ActivityActionCreated
			}
		}
		d.new = ch.New
	}
	for _, ch := range changes {
		var err error
		switch t := activityTables[ch.Table]; {
		case t.item != nil:
			err = r.noteItem(t, ch)
		case t.extends:
			err = r.noteExtension(t, ch)
		}
		if err != nil {
			return err
		}
	}
	if err := r.finishItems(); err != nil {
		return err
	}
	told := []*activityDraft{}
	for _, d := range r.order {
		if tell, err := r.finish(d); err != nil {
			return err
		} else if tell {
			told = append(told, d)
		}
	}
	return r.write(told)
}

// latest is the row after a change, or what was deleted.
func latest(ch db.Change) db.Values {
	if ch.New != nil {
		return ch.New
	}
	return ch.Old
}

// draft is the entry of a record, a new one without an action when nothing of it was seen yet.
func (r *activityRecorder) draft(ref activityRef) *activityDraft {
	d := r.entries[ref]
	if d == nil {
		d = &activityDraft{ref: ref}
		r.entries[ref] = d
		r.order = append(r.order, d)
	}
	return d
}

// belongsTo is the record a row belongs to; nil for one that is nobody's.
func (t *activityTable) belongsTo(r *activityRecorder, row db.Values) (*activityRef, error) {
	kind, id := t.parentType, columnText(row, t.parentID)
	if t.parentKinds != "" {
		kind = columnText(row, t.parentKinds)
		if kind == "task_step" {
			step, err := r.row("task_steps", id)
			if err != nil {
				return nil, err
			}
			kind, id = contract.ActivityEntityTypeTask, columnText(step, "task_id")
		}
		if other := activityOwners[kind]; other != "" {
			kind = other
		}
	}
	if kind == "" || id == "" {
		return nil, nil
	}
	table := activityEntities[kind]
	if table == "" {
		return nil, fmt.Errorf("the activity log knows no %s", kind)
	}
	return &activityRef{table, id}, nil
}

func (r *activityRecorder) noteItem(t *activityTable, ch db.Change) error {
	for _, side := range []struct {
		row   db.Values
		after bool
	}{{ch.Old, false}, {ch.New, true}} {
		if side.row == nil {
			continue
		}
		field, kind, value, err := t.item(r, side.row)
		if err != nil {
			return err
		}
		of, err := t.belongsTo(r, side.row)
		if err != nil {
			return err
		}
		if field == "" || of == nil {
			continue
		}
		if r.items[*of] == nil {
			r.items[*of] = map[string]*itemChange{}
			r.itemsOf = append(r.itemsOf, *of)
		}
		change := r.items[*of][field]
		if change == nil {
			change = &itemChange{kind: kind}
			r.items[*of][field] = change
		}
		whole, err := wholeRow(side.row)
		if err != nil {
			return err
		}
		// Taken out of one side when it is on the other: a list that is written anew loses and gains only what differs.
		if side.after {
			change.after, change.before = settle(change.after, change.before, value, sameActivityValue)
			change.rowsAfter, change.rowsBefore = settle(change.rowsAfter, change.rowsBefore, whole, sameText)
		} else {
			change.before, change.after = settle(change.before, change.after, value, sameActivityValue)
			change.rowsBefore, change.rowsAfter = settle(change.rowsBefore, change.rowsAfter, whole, sameText)
		}
	}
	return nil
}

// settle adds a value to one side, unless the other has it: then it is taken away there.
func settle[T any](to, from []T, value T, equal func(a, b T) bool) ([]T, []T) {
	if i := slices.IndexFunc(from, func(v T) bool { return equal(v, value) }); i >= 0 {
		return to, slices.Delete(from, i, i+1)
	}
	return append(to, value), from
}

func sameText(a, b string) bool { return a == b }

func sameActivityValue(a, b contract.ActivityValue) bool {
	return a.Value == b.Value && same(a.Label, b.Label) && same(a.Currency, b.Currency)
}

// wholeRow is a row as text without what says nothing.
func wholeRow(row db.Values) (string, error) {
	kept := map[string]any{}
	for column, value := range row {
		if column != "id" && column != "created_at" && column != "updated_at" {
			kept[column] = value
		}
	}
	b, err := json.Marshal(kept, json.Deterministic(true))
	return string(b), err
}

func (r *activityRecorder) finishItems() error {
	for _, of := range r.itemsOf {
		fields := make([]string, 0, len(r.items[of]))
		for field := range r.items[of] {
			fields = append(fields, field)
		}
		slices.Sort(fields)
		for _, field := range fields {
			item := r.items[of][field]
			for _, side := range [][]contract.ActivityValue{item.before, item.after} {
				slices.SortStableFunc(side, func(a, b contract.ActivityValue) int { return collate.Compare(or(a.Label, ""), or(b.Label, "")) })
			}
			change := contract.ActivityChange{Field: field, Type: item.kind, Before: item.before, After: item.after}
			if len(item.before)+len(item.after) == 0 {
				if len(item.rowsBefore)+len(item.rowsAfter) == 0 {
					continue
				}
				change.Type = contract.ActivityValueTypeChanged
			}
			if err := r.add(of, change); err != nil {
				return err
			}
		}
	}
	return nil
}

func (r *activityRecorder) noteExtension(t *activityTable, ch db.Change) error {
	of, err := t.belongsTo(r, latest(ch))
	if err != nil || of == nil {
		return err
	}
	changes, err := r.compare(t.fields, ch.Old, ch.New)
	if err != nil {
		return err
	}
	return r.add(*of, changes...)
}

// add puts changes into the entry of a record that may not have been touched itself.
func (r *activityRecorder) add(of activityRef, changes ...contract.ActivityChange) error {
	if len(changes) == 0 {
		return nil
	}
	d := r.draft(of)
	if d.action == "" {
		found, err := r.row(of.table, of.id)
		if err != nil {
			return err
		}
		if found == nil {
			// What it belonged to went without being seen: nothing to tell it by.
			return fmt.Errorf("a change of %s without its row", of.table)
		}
		d.action, d.old, d.new = contract.ActivityActionUpdated, found, found
	}
	d.changes = append(d.changes, changes...)
	return nil
}

// finish completes an entry; false when there is nothing to tell.
func (r *activityRecorder) finish(d *activityDraft) (bool, error) {
	t := activityTables[d.ref.table]
	if d.action == contract.ActivityActionCreated && (t.given || d.new == nil) {
		return false, nil
	}
	if d.new == nil {
		d.action = contract.ActivityActionDeleted
	}
	for _, state := range t.states {
		before, after := d.old[state.column] != nil, d.new[state.column] != nil
		switch {
		case before && state.gone:
			return false, nil
		case d.action != contract.ActivityActionUpdated:
		case !before && after:
			d.action = state.on
		case before && !after && state.off != "":
			d.action = state.off
		}
	}
	changes, err := r.compare(t.fields, d.old, d.new)
	if err != nil {
		return false, err
	}
	d.changes = append(changes, d.changes...)
	if d.action == contract.ActivityActionDeleted && d.new != nil {
		// The row that is left is no change to tell.
		d.changes = nil
	}
	if d.action == contract.ActivityActionUpdated && len(d.changes) == 0 {
		return false, nil
	}
	current := d.new
	if current == nil {
		current = d.old
	}
	if t.parentID != "" {
		d.parent, err = t.belongsTo(r, current)
	}
	return true, err
}

func (r *activityRecorder) write(drafts []*activityDraft) error {
	// First what was done, then what came of it: the notes of a deleted device behind the device.
	made := map[activityRef]bool{}
	for _, d := range drafts {
		if d.action != contract.ActivityActionUpdated {
			made[d.ref] = true
		}
	}
	weight := func(d *activityDraft) int {
		w := 0
		if activityTables[d.ref.table].late {
			w = 1
		}
		if d.parent != nil && made[*d.parent] {
			w += 2
		}
		return w
	}
	slices.SortStableFunc(drafts, func(a, b *activityDraft) int { return cmp.Compare(weight(a), weight(b)) })

	origin := r.s.Origin
	if origin == nil {
		origin = &db.Origin{Source: contract.ActivitySourceAutomation}
	}
	batch, seq := origin.Batch, int64(0)
	if batch == "" {
		batch = db.NewID()
	} else {
		var err error
		if seq, err = db.Value[int64](r.s, "SELECT coalesce(max(seq) + 1, 0) FROM activity_log WHERE batch_id = ?", batch); err != nil {
			return err
		}
	}
	for i, d := range drafts {
		t := activityTables[d.ref.table]
		current := d.new
		if current == nil {
			current = d.old
		}
		title, err := r.title(d.ref.table, current)
		if err != nil {
			return err
		}
		set := db.Set{"batch_id": batch, "seq": seq + int64(i), "actor_user_id": origin.UserID, "source": origin.Source,
			"token_name": origin.TokenName, "action": d.action, "entity_type": t.entity, "entity_id": d.ref.id, "title": filled(&title),
			"changes_json": d.changes}
		if len(d.changes) == 0 {
			set["changes_json"] = []contract.ActivityChange{}
		}
		if t.owner != "" {
			set["private_to_user_id"] = current[t.owner]
		}
		if d.parent != nil {
			name, err := r.name(d.parent.table, d.parent.id)
			if err != nil {
				return err
			}
			set["parent_type"], set["parent_id"], set["parent_title"] = activityTables[d.parent.table].entity, d.parent.id, filled(&name)
		}
		if _, err := db.Insert[row.ActivityLog](r.s, set); err != nil {
			return err
		}
	}
	return nil
}

// row is a row by its id: as the transaction left it, what it deleted, or from the database. Nil when there is none.
func (r *activityRecorder) row(table, id string) (db.Values, error) {
	if id == "" {
		return nil, nil
	}
	ref := activityRef{table, id}
	if found, seen := r.rows[ref]; seen {
		return found, nil
	}
	found, err := r.s.Row(table, id)
	if err != nil {
		return nil, err
	}
	r.rows[ref] = found
	return found, nil
}

func (r *activityRecorder) title(table string, row db.Values) (string, error) {
	name := activityNames[table]
	if t := activityTables[table]; t != nil && t.title != nil {
		name = t.title
	}
	if name == nil || row == nil {
		return "", nil
	}
	title, err := name(r, row)
	return js.Cut(title, activityTitleMax), err
}

// name is what a record is called, "" when it has no name or is gone.
func (r *activityRecorder) name(table, id string) (string, error) {
	found, err := r.row(table, id)
	if err != nil {
		return "", err
	}
	return r.title(table, found)
}

func (r *activityRecorder) reference(table, id string) (contract.ActivityValue, error) {
	name, err := r.name(table, id)
	return contract.ActivityValue{Value: id, Label: filled(&name)}, err
}

// compare is what differs between two rows; either may be nil.
func (r *activityRecorder) compare(fields []activityField, before, after db.Values) ([]contract.ActivityChange, error) {
	var out []contract.ActivityChange
	for _, f := range fields {
		if f.parts != nil {
			parts, err := r.compareParts(f, before, after)
			if err != nil {
				return nil, err
			}
			out = append(out, parts...)
			continue
		}
		if before[f.column] == after[f.column] && (f.currency == "" || before[f.column] == nil || before[f.currency] == after[f.currency]) &&
			(f.with == "" || before[f.with] == after[f.with]) {
			continue
		}
		change := contract.ActivityChange{Field: f.name, Type: f.kind}
		var err error
		if f.kind != contract.ActivityValueTypeChanged {
			if change.Before, err = r.values(f, before); err != nil {
				return nil, err
			}
			if change.After, err = r.values(f, after); err != nil {
				return nil, err
			}
			if before == nil || after == nil {
				// Of a new or deleted record only what it says.
				if v := slices.Concat(change.Before, change.After); len(v) == 0 || len(v) == 1 && unset(f.kind, v[0].Value) {
					continue
				}
			} else if slices.EqualFunc(change.Before, change.After, sameActivityValue) {
				if len(change.Before) == 0 || f.kind == contract.ActivityValueTypeJSON || f.list {
					continue
				}
				change.Type, change.Before, change.After = contract.ActivityValueTypeChanged, nil, nil
			}
		} else if before == nil || after == nil {
			// Of what was added or deleted there is nothing to say without the value.
			continue
		}
		out = append(out, change)
	}
	for i := range out {
		if out[i].Before == nil {
			out[i].Before = []contract.ActivityValue{}
		}
		if out[i].After == nil {
			out[i].After = []contract.ActivityValue{}
		}
	}
	return out, nil
}

func unset(kind, value string) bool {
	return kind == contract.ActivityValueTypeBoolean && value == "false" || kind == contract.ActivityValueTypeNumber && value == "0"
}

// compareParts compares the keys of a JSON object like columns.
func (r *activityRecorder) compareParts(f activityField, before, after db.Values) ([]contract.ActivityChange, error) {
	if before[f.column] == after[f.column] {
		return nil, nil
	}
	open := func(row db.Values) (db.Values, error) {
		if row == nil {
			return nil, nil
		}
		var object map[string]any
		if err := json.Unmarshal([]byte(columnText(row, f.column)), &object); err != nil {
			return nil, fmt.Errorf("%s is no JSON object", f.column)
		}
		out := db.Values{}
		for key, value := range object {
			switch value.(type) {
			case []any, map[string]any:
				b, err := json.Marshal(value, json.Deterministic(true))
				if err != nil {
					return nil, err
				}
				out[key] = string(b)
			default:
				out[key] = value
			}
		}
		return out, nil
	}
	old, err := open(before)
	if err != nil {
		return nil, err
	}
	now, err := open(after)
	if err != nil {
		return nil, err
	}
	return r.compare(f.parts, old, now)
}

// values is what a field of a row holds, empty for nothing.
func (r *activityRecorder) values(f activityField, row db.Values) ([]contract.ActivityValue, error) {
	cell := row[f.column]
	if cell == nil || cell == "" {
		return nil, nil
	}
	if f.list {
		var items []string
		if err := json.Unmarshal([]byte(columnText(row, f.column)), &items); err != nil {
			return nil, fmt.Errorf("%s is no JSON list", f.column)
		}
		out := make([]contract.ActivityValue, len(items))
		for i, item := range items {
			out[i].Value = item
			if f.refers != "" {
				var err error
				if out[i], err = r.reference(f.refers, item); err != nil {
					return nil, err
				}
			}
		}
		return out, nil
	}
	value := contract.ActivityValue{Value: cellText(cell)}
	switch f.kind {
	case contract.ActivityValueTypeText:
		value.Value = js.Cut(withoutSecrets(value.Value), activityTextMax)
	case contract.ActivityValueTypeBoolean:
		value.Value = strconv.FormatBool(cell == int64(1) || cell == true)
	case contract.ActivityValueTypeInstant:
		value.Value = instantText(cell)
	case contract.ActivityValueTypeMoney:
		currency := columnText(row, f.currency)
		value.Currency = filled(&currency)
	case contract.ActivityValueTypeReference:
		var err error
		if value, err = r.reference(f.refers, value.Value); err != nil {
			return nil, err
		}
	case contract.ActivityValueTypeJSON:
		// The same document is the same text.
		var document any
		if err := json.Unmarshal([]byte(value.Value), &document); err != nil {
			return nil, fmt.Errorf("%s is no JSON", f.column)
		}
		b, err := json.Marshal(document, json.Deterministic(true))
		if err != nil {
			return nil, err
		}
		value.Value = string(b)
	}
	return []contract.ActivityValue{value}, nil
}

func cellText(cell any) string {
	switch v := cell.(type) {
	case nil:
		return ""
	case string:
		return v
	case int64:
		return strconv.FormatInt(v, 10)
	case float64:
		return js.String(v)
	}
	return fmt.Sprint(cell)
}

// instantText is a time of the database as the API writes it.
func instantText(cell any) string {
	switch v := cell.(type) {
	case int64:
		return dates.ISO(v)
	case float64:
		return dates.ISO(int64(v))
	}
	return ""
}

// withoutSecrets cuts a text off where a secret block may begin, as the search index does. The log outlives the text.
func withoutSecrets(text string) string {
	if !strings.Contains(strings.ToLower(text), "secret") {
		return text
	}
	open, _, _ := strings.Cut(text, ":::")
	return open
}
