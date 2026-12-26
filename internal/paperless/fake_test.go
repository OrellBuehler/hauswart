package paperless

// A small fake Paperless-ngx for the tests, the port of fake-server.ts as far as the Go tests need it.

import (
	"cmp"
	"encoding/json/v2"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeNote struct {
	ID      int64  `json:"id"`
	Note    string `json:"note"`
	Created string `json:"created"`
	User    int64  `json:"user"`
}

type fakeDoc struct {
	ID            int64
	Title         string
	Created       string
	Modified      string
	Correspondent *int64
	Tags          []int64
	Owner         *int64
	ViewGroups    []int64
	Fields        map[int64]any
	Notes         []fakeNote
	Original      []byte
	ContentType   string
	Disposition   string
}

type fakeUser struct {
	ID       int64   `json:"id"`
	Username string  `json:"username"`
	Groups   []int64 `json:"-"`
}

type fakeRequest struct {
	method, path string
	query        url.Values
	header       http.Header
	body         string
}

type fakeUpload struct {
	fields   url.Values
	fileName string
	fileType string
	size     int
}

type fake struct {
	*httptest.Server
	mu       sync.Mutex
	accounts map[string]fakeUser
	accepted []int
	docs     map[int64]*fakeDoc
	tags     []map[string]any
	// lists holds correspondents, custom_fields, groups and storage_paths.
	lists                   map[string][]map[string]any
	strict, wrongHost, gone bool
	redirect                bool
	pageSize                int
	delay                   time.Duration
	// download is normal, chunked or stall.
	download    string
	taskShape   string
	taskSteps   []string
	polls       map[string]int
	uploads     []fakeUpload
	newDocument int64
	failures    map[string]int
	requests    []fakeRequest
}

func newFake(t *testing.T) *fake {
	t.Helper()
	f := &fake{accounts: map[string]fakeUser{"test-token": {ID: 1, Username: "admin"}}, accepted: []int{9, 10},
		docs: map[int64]*fakeDoc{}, lists: map[string][]map[string]any{}, download: "normal", taskShape: "v9",
		taskSteps: []string{"success"}, polls: map[string]int{}, newDocument: 900, failures: map[string]int{}}
	f.Server = httptest.NewServer(http.HandlerFunc(f.handle))
	t.Cleanup(f.Close)
	return f
}

func (f *fake) add(d fakeDoc) *fakeDoc {
	d.Title = cmp.Or(d.Title, fmt.Sprintf("Synthetic document %d", d.ID))
	d.Created = cmp.Or(d.Created, "2026-01-15")
	d.Modified = cmp.Or(d.Modified, "2026-09-01T10:00:00+00:00")
	f.mu.Lock()
	defer f.mu.Unlock()
	f.docs[d.ID] = &d
	return &d
}

// failNext answers the next request whose path contains part with status.
func (f *fake) failNext(part string, status int) { f.failures[part] = status }

func (f *fake) to(part, method string) []fakeRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []fakeRequest
	for _, r := range f.requests {
		if strings.Contains(r.path, part) && (method == "" || r.method == method) {
			out = append(out, r)
		}
	}
	return out
}

func (f *fake) forget() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = nil
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.MarshalWrite(w, body)
}

func (f *fake) visible(d *fakeDoc, user fakeUser) bool {
	return !f.strict || d.Owner == nil || *d.Owner == user.ID ||
		slices.ContainsFunc(d.ViewGroups, func(g int64) bool { return slices.Contains(user.Groups, g) })
}

func (f *fake) wire(d *fakeDoc) map[string]any {
	fields := []map[string]any{}
	for _, id := range slices.Sorted(maps.Keys(d.Fields)) {
		fields = append(fields, map[string]any{"field": id, "value": d.Fields[id]})
	}
	return map[string]any{"id": d.ID, "title": d.Title, "created": d.Created, "created_date": d.Created, "modified": d.Modified,
		"correspondent": d.Correspondent, "tags": append([]int64{}, d.Tags...), "mime_type": "application/pdf", "page_count": 1,
		"owner": d.Owner, "custom_fields": fields, "notes": append([]fakeNote{}, d.Notes...)}
}

func (f *fake) page(u *url.URL, items []map[string]any) map[string]any {
	size, _ := strconv.Atoi(u.Query().Get("page_size"))
	size = cmp.Or(f.pageSize, size, 25)
	page, _ := strconv.Atoi(u.Query().Get("page"))
	page = cmp.Or(page, 1)
	var next *string
	if page*size < len(items) {
		q := u.Query()
		q.Set("page", strconv.Itoa(page+1))
		host := f.URL
		if f.wrongHost {
			host = "http://wrong-host.invalid"
		}
		next = new(host + u.Path + "?" + q.Encode())
	}
	slice := items[min((page-1)*size, len(items)):min(page*size, len(items))]
	return map[string]any{"count": len(items), "next": next, "results": append([]map[string]any{}, slice...)}
}

func numbers(list string) []int64 {
	var out []int64
	for part := range strings.SplitSeq(list, ",") {
		n, _ := strconv.ParseInt(part, 10, 64)
		out = append(out, n)
	}
	return out
}

func (f *fake) list(u *url.URL, user fakeUser) map[string]any {
	q := u.Query()
	keep := func(d *fakeDoc) bool {
		has := func(tag int64) bool { return slices.Contains(d.Tags, tag) }
		if v := q.Get("tags__id__all"); v != "" && slices.ContainsFunc(numbers(v), func(t int64) bool { return !has(t) }) {
			return false
		}
		if v := q.Get("tags__id__in"); v != "" && !slices.ContainsFunc(numbers(v), has) {
			return false
		}
		if v := q.Get("correspondent__id"); v != "" && (d.Correspondent == nil || strconv.FormatInt(*d.Correspondent, 10) != v) {
			return false
		}
		if v := q.Get("id__in"); v != "" && !slices.Contains(numbers(v), d.ID) {
			return false
		}
		if v := q.Get("modified__gt"); v != "" {
			after, _ := time.Parse(time.RFC3339, v)
			modified, _ := time.Parse(time.RFC3339, d.Modified)
			if !modified.After(after) {
				return false
			}
		}
		return strings.Contains(strings.ToLower(d.Title), strings.ToLower(q.Get("text")))
	}
	var found []*fakeDoc
	for _, id := range slices.Sorted(maps.Keys(f.docs)) {
		if d := f.docs[id]; f.visible(d, user) && keep(d) {
			found = append(found, d)
		}
	}
	switch q.Get("ordering") {
	case "modified":
		slices.SortStableFunc(found, func(a, b *fakeDoc) int { return cmp.Compare(a.Modified, b.Modified) })
	case "-created":
		slices.SortStableFunc(found, func(a, b *fakeDoc) int { return cmp.Compare(b.Created, a.Created) })
	}
	items := make([]map[string]any, len(found))
	for i, d := range found {
		items[i] = f.wire(d)
	}
	return f.page(u, items)
}

func (f *fake) handle(w http.ResponseWriter, r *http.Request) {
	body := ""
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/") {
		data, _ := io.ReadAll(r.Body)
		body = string(data)
	}
	f.mu.Lock()
	f.requests = append(f.requests, fakeRequest{r.Method, r.URL.Path, r.URL.Query(), r.Header.Clone(), body})
	delay := f.delay
	f.mu.Unlock()
	time.Sleep(delay)

	f.mu.Lock()
	defer f.mu.Unlock()
	if f.redirect || !strings.HasSuffix(r.URL.Path, "/") {
		w.Header().Set("Location", "https://elsewhere.invalid/")
		w.WriteHeader(http.StatusMovedPermanently)
		return
	}
	user, known := f.accounts[strings.TrimPrefix(r.Header.Get("Authorization"), "Token ")]
	if !known {
		reply(w, 401, map[string]any{"detail": "Invalid token."})
		return
	}
	w.Header().Set("X-Version", "2.20.3")
	_, version, _ := strings.Cut(r.Header.Get("Accept"), "version=")
	if n, err := strconv.Atoi(version); err == nil && !slices.Contains(f.accepted, n) {
		w.WriteHeader(http.StatusNotAcceptable)
		return
	}
	for part, status := range f.failures {
		if strings.Contains(r.URL.Path, part) {
			delete(f.failures, part)
			reply(w, status, map[string]any{"detail": "injected failure"})
			return
		}
	}
	_, path, _ := strings.Cut(r.URL.Path, "/api/")
	parts := append(strings.Split(strings.TrimSuffix(path, "/"), "/"), "", "")
	root, second, third := parts[0], parts[1], parts[2]
	notFound := func() { reply(w, 404, map[string]any{"detail": "Not found."}) }

	switch {
	case root == "ui_settings":
		reply(w, 200, map[string]any{"user": user})
	case root == "documents" && second == "":
		reply(w, 200, f.list(r.URL, user))
	case root == "documents" && second == "post_document":
		f.receive(w, r, user)
	case root == "documents":
		id, _ := strconv.ParseInt(second, 10, 64)
		d := f.docs[id]
		if d == nil || !f.visible(d, user) {
			notFound()
			return
		}
		f.document(w, r, d, user, third, body)
	case root == "tags":
		reply(w, 200, f.page(r.URL, f.tags))
	case root == "correspondents" || root == "custom_fields" || root == "groups" || root == "storage_paths":
		reply(w, 200, f.page(r.URL, f.lists[root]))
	case root == "tasks":
		f.task(w, r.URL.Query().Get("task_id"))
	default:
		notFound()
	}
}

func (f *fake) document(w http.ResponseWriter, r *http.Request, d *fakeDoc, user fakeUser, what, body string) {
	switch {
	case what == "" && r.Method == http.MethodPatch:
		if d.Owner != nil && *d.Owner != user.ID {
			reply(w, 403, map[string]any{"detail": "forbidden"})
			return
		}
		var patch struct {
			Owner       *int64 `json:"owner"`
			Permissions struct {
				View struct {
					Groups []int64 `json:"groups"`
				} `json:"view"`
			} `json:"set_permissions"`
		}
		json.Unmarshal([]byte(body), &patch)
		d.Owner, d.ViewGroups = patch.Owner, patch.Permissions.View.Groups
		reply(w, 200, f.wire(d))
	case what == "notes":
		if r.Method == http.MethodPost {
			var in struct {
				Note string `json:"note"`
			}
			json.Unmarshal([]byte(body), &in)
			d.Notes = append(d.Notes, fakeNote{int64(len(d.Notes) + 1), in.Note, "2026-09-02T08:00:00+00:00", user.ID})
		}
		reply(w, 200, append([]fakeNote{}, d.Notes...))
	case what == "preview" || what == "download" || what == "thumb":
		data, contentType := d.Original, cmp.Or(d.ContentType, "application/pdf")
		if what == "thumb" {
			data, contentType = []byte("RIFFxxxxWEBPsynthetic"), "image/webp"
		}
		if data == nil {
			reply(w, 404, map[string]any{"detail": "Not found."})
			return
		}
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("Content-Disposition", cmp.Or(d.Disposition, fmt.Sprintf(`inline; filename="doc-%d.pdf"`, d.ID)))
		if f.download == "normal" {
			w.Header().Set("Content-Length", strconv.Itoa(len(data)))
			w.Write(data)
			return
		}
		// Without a length, in pieces; a stalled one stops after the first.
		w.Write(data[:len(data)/4])
		w.(http.Flusher).Flush()
		if f.download == "stall" {
			f.mu.Unlock()
			<-r.Context().Done()
			f.mu.Lock()
			return
		}
		w.Write(data[len(data)/4:])
	default:
		reply(w, 404, map[string]any{"detail": "Not found."})
	}
}

func (f *fake) receive(w http.ResponseWriter, r *http.Request, user fakeUser) {
	if status, ok := f.failures["post_document"]; ok {
		reply(w, status, map[string]any{"error": "rejected"})
		return
	}
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		reply(w, 400, map[string]any{"error": err.Error()})
		return
	}
	file, header, err := r.FormFile("document")
	if err != nil {
		reply(w, 400, map[string]any{"error": "no file"})
		return
	}
	data, _ := io.ReadAll(file)
	f.uploads = append(f.uploads, fakeUpload{url.Values(r.MultipartForm.Value), header.Filename, header.Header.Get("Content-Type"), len(data)})
	reply(w, 200, fmt.Sprintf("b3f1c0de-0000-4000-8000-%012d", len(f.uploads)))
}

func (f *fake) task(w http.ResponseWriter, id string) {
	var tasks []map[string]any
	var n int
	if _, err := fmt.Sscanf(id, "b3f1c0de-0000-4000-8000-%d", &n); err == nil && n >= 1 && n <= len(f.uploads) {
		step := f.taskSteps[min(f.polls[id], len(f.taskSteps)-1)]
		f.polls[id]++
		if step == "success" {
			upload := f.uploads[n-1]
			if f.docs[f.newDocument] == nil {
				f.docs[f.newDocument] = &fakeDoc{ID: f.newDocument, Title: upload.fields.Get("title"), Created: "2026-09-02",
					Modified: "2026-09-02T08:00:00+00:00"}
			}
		}
		tasks = f.taskBody(step, id)
	}
	if f.taskShape == "v9" {
		reply(w, 200, append([]map[string]any{}, tasks...))
		return
	}
	reply(w, 200, map[string]any{"count": len(tasks), "results": append([]map[string]any{}, tasks...)})
}

func (f *fake) taskBody(step, id string) []map[string]any {
	old := f.taskShape == "v9"
	body := map[string]any{"task_id": id}
	switch {
	case step == "missing":
		return nil
	case step == "success" && old:
		maps.Copy(body, map[string]any{"status": "SUCCESS", "related_document": strconv.FormatInt(f.newDocument, 10)})
	case step == "success":
		maps.Copy(body, map[string]any{"status": "success", "related_document_ids": []int64{f.newDocument}})
	case step == "duplicate" && old:
		maps.Copy(body, map[string]any{"status": "FAILURE", "result": "It is a duplicate of Other (#7)"})
	case step == "duplicate":
		maps.Copy(body, map[string]any{"status": "failure", "result_data": map[string]any{"duplicate_of": 7}})
	case step == "failure":
		maps.Copy(body, map[string]any{"status": "FAILURE", "result": "boom"})
	default:
		body["status"] = strings.ToUpper(step)
	}
	return []map[string]any{body}
}
