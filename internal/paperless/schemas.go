package paperless

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
)

// The answers of Paperless, as far as they are used.

// item is an entry of a list.
type item interface{ invalid() string }

type page[T item] struct {
	Next    *string `json:"next"`
	Results []T     `json:"results"`
}

func (p *page[T]) invalid() string {
	if p.Results == nil {
		return "results"
	}
	return invalidItems("results.", p.Results)
}

func invalidItems[T item](prefix string, items []T) string {
	for i, it := range items {
		if at := it.invalid(); at != valid {
			return prefix + strconv.Itoa(i) + "." + at
		}
	}
	return valid
}

type document struct {
	ID            int64   `json:"id"`
	Title         *string `json:"title"`
	Created       *string `json:"created"`
	CreatedDate   *string `json:"created_date"`
	Modified      *string `json:"modified"`
	Correspondent *int64  `json:"correspondent"`
	Tags          []int64 `json:"tags"`
	MimeType      *string `json:"mime_type"`
	PageCount     *int64  `json:"page_count"`
	CustomFields  []struct {
		Field int64          `json:"field"`
		Value jsontext.Value `json:"value"`
	} `json:"custom_fields"`
	Notes []struct {
		ID *int64 `json:"id"`
	} `json:"notes"`
}

func (d document) invalid() string {
	switch {
	case d.ID <= 0:
		return "id"
	case d.Correspondent != nil && *d.Correspondent <= 0:
		return "correspondent"
	case slices.ContainsFunc(d.Tags, func(tag int64) bool { return tag <= 0 }):
		return "tags"
	}
	for _, f := range d.CustomFields {
		if f.Field <= 0 {
			return "custom_fields"
		}
	}
	for _, n := range d.Notes {
		if n.ID == nil {
			return "notes"
		}
	}
	return valid
}

// dateOf is the date a value starts with, nil when it starts with none.
func dateOf(value string) *string {
	if len(value) < 10 || !dates.IsValid(value[:10]) {
		return nil
	}
	return new(value[:10])
}

// customDate reads a custom field as a date: date fields hold `YYYY-MM-DD`, a datetime is cut to its date.
func (d document) customDate(field *int64) *string {
	if field == nil || *field == 0 {
		return nil
	}
	for _, f := range d.CustomFields {
		if f.Field == *field {
			var text string
			if f.Value.Kind() != '"' || json.Unmarshal(f.Value, &text) != nil {
				return nil
			}
			return dateOf(text)
		}
	}
	return nil
}

// meta is the document in the core's neutral shape.
func (d document) meta(names taxonomy, warranty, extended *int64) core.DocumentMeta {
	m := core.DocumentMeta{ExternalID: d.ID, ModifiedAt: d.Modified, CorrespondentID: d.Correspondent, MimeType: d.MimeType,
		PageCount: d.PageCount, NoteCount: int64(len(d.Notes)), TagIDs: append([]int64{}, d.Tags...), TagNames: []string{},
		WarrantyUntil: d.customDate(warranty), WarrantyExtendedUntil: d.customDate(extended)}
	if d.Title != nil {
		m.Title = *d.Title
	}
	if d.CreatedDate != nil {
		m.CreatedDate = dateOf(*d.CreatedDate)
	}
	if m.CreatedDate == nil && d.Created != nil {
		m.CreatedDate = dateOf(*d.Created)
	}
	if d.Correspondent != nil {
		if name, ok := names.correspondents[*d.Correspondent]; ok {
			m.CorrespondentName = &name
		}
	}
	for _, tag := range d.Tags {
		if name, ok := names.tags[tag]; ok {
			m.TagNames = append(m.TagNames, name)
		}
	}
	return m
}

type named struct {
	ID   int64   `json:"id"`
	Name *string `json:"name"`
}

func (n named) invalid() string {
	switch {
	case n.ID <= 0:
		return "id"
	case n.Name == nil:
		return "name"
	}
	return valid
}

type tag struct {
	named
	Color         *string `json:"color"`
	DocumentCount *int64  `json:"document_count"`
}

type correspondent struct {
	named
	DocumentCount *int64 `json:"document_count"`
}

type customField struct {
	named
	DataType *string `json:"data_type"`
}

func (f customField) invalid() string {
	if f.DataType == nil {
		return "data_type"
	}
	return f.named.invalid()
}

type storagePath struct {
	named
	Path *string `json:"path"`
}

// listed is a list that comes bare or as the results of a page: notes and tasks changed between versions.
type listed[T item] struct{ items []T }

func (l *listed[T]) UnmarshalJSONFrom(dec *jsontext.Decoder) error {
	if dec.PeekKind() == '[' {
		return json.UnmarshalDecode(dec, &l.items)
	}
	var wrapped struct {
		Results []T `json:"results"`
	}
	err := json.UnmarshalDecode(dec, &wrapped)
	l.items = wrapped.Results
	return err
}

func (l *listed[T]) invalid() string {
	if l.items == nil {
		return ""
	}
	return invalidItems("", l.items)
}

type note struct {
	ID   *int64  `json:"id"`
	Note *string `json:"note"`
}

func (n note) invalid() string {
	switch {
	case n.ID == nil:
		return "id"
	case n.Note == nil:
		return "note"
	}
	return valid
}

type settings struct {
	User *struct {
		ID       int64   `json:"id"`
		Username *string `json:"username"`
	} `json:"user"`
}

func (s *settings) invalid() string {
	if s.User != nil && s.User.ID <= 0 {
		return "user.id"
	}
	return valid
}

// taskReference is the answer to an upload: the id of the task, bare or in an object.
type taskReference struct{ id string }

func (r *taskReference) UnmarshalJSONFrom(dec *jsontext.Decoder) error {
	if dec.PeekKind() == '"' {
		return json.UnmarshalDecode(dec, &r.id)
	}
	var wrapped struct {
		TaskID string `json:"task_id"`
	}
	err := json.UnmarshalDecode(dec, &wrapped)
	r.id = wrapped.TaskID
	return err
}

func (r *taskReference) invalid() string {
	if r.id == "" {
		return ""
	}
	return valid
}

type rawTask struct {
	Status *string `json:"status"`
	// 2.x returns a string, 3.x a number.
	RelatedDocument    jsontext.Value   `json:"related_document"`
	RelatedDocumentIDs []jsontext.Value `json:"related_document_ids"`
	Result             *string          `json:"result"`
	ResultData         *struct {
		DocumentID  jsontext.Value `json:"document_id"`
		DuplicateOf jsontext.Value `json:"duplicate_of"`
	} `json:"result_data"`
}

func (t rawTask) invalid() string {
	if t.Status == nil {
		return "status"
	}
	return valid
}

type task struct {
	// status is pending, started, success, failure or revoked.
	status string
	// documentID is the created document once the task succeeded; duplicateOf is set when it failed because Paperless
	// already holds this very file.
	documentID, duplicateOf *int64
}

var (
	digits      = regexp.MustCompile(`^\d{1,12}$`)
	createdID   = regexp.MustCompile(`\bid (\d+)\b`)
	duplicateID = regexp.MustCompile(`(?i)duplicate of .*\(#(\d+)\)`)
)

// asID is the first of the values that is a document id, as a number or as text.
func asID(values ...jsontext.Value) *int64 {
	for _, v := range values {
		text := string(v)
		if v.Kind() == '"' {
			if json.Unmarshal(v, &text) != nil || !digits.MatchString(text) {
				continue
			}
		}
		if n, err := strconv.ParseFloat(text, 64); err == nil && n > 0 && n == float64(int64(n)) {
			return new(int64(n))
		}
	}
	return nil
}

func inResult(t rawTask, pattern *regexp.Regexp) jsontext.Value {
	if t.Result != nil {
		if found := pattern.FindStringSubmatch(*t.Result); found != nil {
			return jsontext.Value(`"` + found[1] + `"`)
		}
	}
	return nil
}

// interpret reads a task in either API shape.
func interpret(t rawTask) task {
	var data struct{ document, duplicate jsontext.Value }
	if t.ResultData != nil {
		data.document, data.duplicate = t.ResultData.DocumentID, t.ResultData.DuplicateOf
	}
	switch status := strings.ToLower(*t.Status); status {
	case "success":
		var first jsontext.Value
		if len(t.RelatedDocumentIDs) > 0 {
			first = t.RelatedDocumentIDs[0]
		}
		return task{status: status, documentID: asID(t.RelatedDocument, first, data.document, inResult(t, createdID))}
	case "failure", "revoked":
		return task{status: status, duplicateOf: asID(data.duplicate, inResult(t, duplicateID))}
	case "started":
		return task{status: status}
	}
	return task{status: "pending"}
}
