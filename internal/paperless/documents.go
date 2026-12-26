package paperless

import (
	"bytes"
	"context"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/js"
)

// Without the OCR text: a page of long documents would otherwise exceed the size cap.
const documentFields = "id,title,created,created_date,modified,added,correspondent,document_type,storage_path,tags," +
	"archive_serial_number,original_file_name,mime_type,page_count,owner,user_can_change,custom_fields,notes"

// documentQuery is what a list of documents is narrowed by; a zero field narrows nothing.
type documentQuery struct {
	text          string
	tagsAll       []int64
	tagsAny       []int64
	correspondent *int64
	idIn          []int64
	ordering      string
	modifiedAfter string
	pageSize      int64
}

func ids(values []int64) string {
	texts := make([]string, len(values))
	for i, v := range values {
		texts[i] = strconv.FormatInt(v, 10)
	}
	return strings.Join(texts, ",")
}

func (q documentQuery) values() url.Values {
	v := url.Values{"page_size": {strconv.FormatInt(q.pageSize, 10)}, "fields": {documentFields}}
	set := func(name, value string) {
		if value != "" {
			v.Set(name, value)
		}
	}
	set("text", q.text)
	set("tags__id__all", ids(q.tagsAll))
	set("tags__id__in", ids(q.tagsAny))
	set("id__in", ids(q.idIn))
	set("ordering", q.ordering)
	set("modified__gt", q.modifiedAfter)
	if q.correspondent != nil {
		v.Set("correspondent__id", strconv.FormatInt(*q.correspondent, 10))
	}
	return v
}

// documents is one page of the documents.
func (cl *client) documents(ctx context.Context, q documentQuery) ([]document, error) {
	var p page[document]
	err := cl.get(ctx, "documents", q.values(), &p)
	return p.Results, err
}

func notesPath(documentID int64) string {
	return "documents/" + strconv.FormatInt(documentID, 10) + "/notes"
}

func (cl *client) notes(ctx context.Context, documentID int64) ([]note, error) {
	var out listed[note]
	err := cl.get(ctx, notesPath(documentID), nil, &out)
	return out.items, err
}

func (cl *client) addNote(ctx context.Context, documentID int64, text string) error {
	var out listed[note]
	return cl.send(ctx, http.MethodPost, notesPath(documentID), map[string]string{"note": js.Trim(text)}, &out)
}

// Types that are safe to show inline: never HTML or SVG.
var inlineTypes = map[string]bool{
	"application/pdf": true, "image/png": true, "image/jpeg": true, "image/webp": true, "image/gif": true,
	"image/avif": true, "image/bmp": true, "image/tiff": true, "text/plain": true,
}

// capped yields at most limit bytes and fails beyond them.
type capped struct {
	body io.ReadCloser
	left int64
}

func (r *capped) Read(p []byte) (int, error) {
	n, err := r.body.Read(p)
	if r.left -= int64(n); r.left < 0 {
		return 0, fail("too_large", "")
	}
	if err != nil && err != io.EOF {
		err = classify(err)
	}
	return n, err
}

func (r *capped) Close() error { return r.body.Close() }

// file opens the preview (PDF or image), thumbnail (WebP) or download of a document as a stream. original selects the
// original file instead of the archived PDF for downloads.
func (cl *client) file(ctx context.Context, documentID int64, kind string, original bool) (*core.DocumentFile, error) {
	var query url.Values
	if kind == "download" && original {
		query = url.Values{"original": {"true"}}
	}
	id := strconv.FormatInt(documentID, 10)
	res, err := cl.fetch(ctx, http.MethodGet, cl.url("documents/"+id+"/"+kind, query), "*/*", nil, cl.downloadTimeout)
	if err != nil {
		return nil, err
	}
	if err := check(res); err != nil {
		return nil, err
	}
	if res.ContentLength > cl.maxDownload {
		res.Body.Close()
		return nil, fail("too_large", "")
	}
	mediaType, _, _ := strings.Cut(res.Header.Get("Content-Type"), ";")
	mediaType = strings.ToLower(js.Trim(mediaType))
	out := &core.DocumentFile{Body: &capped{res.Body, cl.maxDownload}, ContentType: "application/octet-stream",
		Filename: filenameFromDisposition(res.Header.Get("Content-Disposition"), "document-"+id)}
	if inlineTypes[mediaType] {
		out.ContentType, out.InlineSafe = mediaType, true
	}
	if res.ContentLength >= 0 {
		out.Size = &res.ContentLength
	}
	return out, nil
}

var (
	encodedName = regexp.MustCompile(`(?i)filename\*\s*=\s*(?:[\w-]+)?'[^']*'([^;]+)`)
	plainName   = regexp.MustCompile(`(?i)filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))`)
	escaped     = regexp.MustCompile(`\\(.)`)
)

// filenameFromDisposition is the file name of a Content-Disposition header, sanitised; fallback when there is none.
func filenameFromDisposition(header, fallback string) string {
	name := ""
	if found := encodedName.FindStringSubmatch(header); found != nil {
		if decoded, err := url.PathUnescape(js.Trim(found[1])); err == nil && utf8.ValidString(decoded) {
			name = decoded
		}
	}
	if found := plainName.FindStringSubmatch(header); name == "" && found != nil {
		name = escaped.ReplaceAllString(found[1]+found[2], "$1")
	}
	return sanitizeFilename(name, fallback)
}

func sanitizeFilename(name, fallback string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r <= 0x1f || r == 0x7f || r == 0x200e || r == 0x200f || r >= 0x202a && r <= 0x202e || strings.ContainsRune(`"\/<>|:*?`, r) {
			return '_'
		}
		return r
	}, name)
	cleaned = strings.TrimLeftFunc(cleaned, func(r rune) bool { return r == '.' || js.Trim(string(r)) == "" })
	cleaned = js.Cut(js.Trim(cleaned), 200)
	if strings.Trim(cleaned, "_") == "" {
		return fallback
	}
	return cleaned
}

var taskID = regexp.MustCompile(`^[0-9a-zA-Z-]{8,64}$`)

// upload hands a file over for consumption with the configured tags, correspondent and storage path, and answers the id
// of the task. The file is read while it is sent.
func (cl *client) upload(ctx context.Context, config contract.DocumentProviderConfig, request core.UploadRequest) (string, error) {
	if request.Size == 0 {
		return "", fail("invalid_input", "the file is empty")
	}
	if request.Size > cl.maxUpload {
		return "", fail("too_large", "the upload")
	}
	// The multipart body around the file: what comes before it and what after.
	var head, tail bytes.Buffer
	out := &switched{&head}
	form := multipart.NewWriter(out)
	part := textproto.MIMEHeader{}
	part.Set("Content-Disposition", multipart.FileContentDisposition("document", sanitizeFilename(request.Filename, "document")))
	part.Set("Content-Type", request.ContentType)
	if request.ContentType == "" {
		part.Set("Content-Type", "application/octet-stream")
	}
	if _, err := form.CreatePart(part); err != nil {
		return "", err
	}
	out.to = &tail
	fields := [][2]string{{"title", js.Cut(request.Title, 128)}}
	for _, tag := range config.UploadTagIDs {
		fields = append(fields, [2]string{"tags", strconv.FormatInt(tag, 10)})
	}
	if id := config.UploadCorrespondentID.V; id != nil {
		fields = append(fields, [2]string{"correspondent", strconv.FormatInt(*id, 10)})
	}
	if id := config.UploadStoragePathID.V; id != nil {
		fields = append(fields, [2]string{"storage_path", strconv.FormatInt(*id, 10)})
	}
	for _, f := range fields {
		if err := form.WriteField(f[0], f[1]); err != nil {
			return "", err
		}
	}
	if err := form.Close(); err != nil {
		return "", err
	}
	body := &payload{form.FormDataContentType(), int64(head.Len()) + request.Size + int64(tail.Len()), func() (io.ReadCloser, error) {
		file, err := request.Open()
		if err != nil {
			return nil, err
		}
		return struct {
			io.Reader
			io.Closer
		}{io.MultiReader(bytes.NewReader(head.Bytes()), file, bytes.NewReader(tail.Bytes())), file}, nil
	}}
	var task taskReference
	if err := cl.call(ctx, http.MethodPost, "documents/post_document", nil, body, cl.uploadTimeout, &task); err != nil {
		return "", err
	}
	if !taskID.MatchString(task.id) {
		return "", fail("invalid_response", "bad task id")
	}
	return task.id, nil
}

// switched writes to whatever it points at now.
type switched struct{ to io.Writer }

func (s *switched) Write(p []byte) (int, error) { return s.to.Write(p) }

// task is the state of a consumption task; nil while Paperless does not know it yet (right after an upload that can be
// a moment).
func (cl *client) task(ctx context.Context, id string) (*task, error) {
	var tasks listed[rawTask]
	if err := cl.get(ctx, "tasks", url.Values{"task_id": {id}}, &tasks); err != nil || len(tasks.items) == 0 {
		return nil, err
	}
	return new(interpret(tasks.items[0])), nil
}

// waitForTask polls until the task is finished, at most for timeout.
func (cl *client) waitForTask(ctx context.Context, id string, timeout, poll time.Duration) (task, error) {
	deadline := time.Now().Add(timeout)
	for {
		found, err := cl.task(ctx, id)
		if err != nil {
			return task{}, err
		}
		if found != nil && found.status != "pending" && found.status != "started" {
			return *found, nil
		}
		if time.Now().Add(poll).After(deadline) {
			return task{}, fail("timeout", "the task is still running")
		}
		select {
		case <-ctx.Done():
			return task{}, classify(ctx.Err())
		case <-time.After(poll):
		}
	}
}

// share sets the owner and the groups that may view and change a document. Paperless replaces the permission sets; the
// token's user has to own the document or be a superuser.
func (cl *client) share(ctx context.Context, documentID int64, owner *int64, groups []int64) error {
	set := map[string]any{"users": []int64{}, "groups": groups}
	body := map[string]any{"set_permissions": map[string]any{"view": set, "change": set}}
	if owner != nil {
		body["owner"] = *owner
	}
	var out document
	return cl.send(ctx, http.MethodPatch, "documents/"+strconv.FormatInt(documentID, 10), body, &out)
}

// settings names the account the token belongs to, when the server tells. It is also the test of a connection.
func (cl *client) settings(ctx context.Context) (settings, error) {
	var out settings
	err := cl.get(ctx, "ui_settings", nil, &out)
	return out, err
}

// taxonomy is the names of tags and correspondents, so documents carry them without a lookup per document.
type taxonomy struct{ tags, correspondents map[int64]string }

func (cl *client) taxonomy(ctx context.Context) (taxonomy, error) {
	out := taxonomy{map[int64]string{}, map[int64]string{}}
	tags, err := all[tag](ctx, cl, "tags")
	if err != nil {
		return out, err
	}
	correspondents, err := all[correspondent](ctx, cl, "correspondents")
	for _, t := range tags {
		out.tags[t.ID] = *t.Name
	}
	for _, c := range correspondents {
		out.correspondents[c.ID] = *c.Name
	}
	return out, err
}

type cachedTaxonomy struct {
	at    time.Time
	names taxonomy
}

// A short-lived copy per connection: interactive calls need names, not a fresh list each time.
var (
	taxonomyLock sync.Mutex
	taxonomies   = map[string]cachedTaxonomy{}
)

func (cl *client) taxonomyOf(ctx context.Context, connectionID string) (taxonomy, error) {
	taxonomyLock.Lock()
	cached, ok := taxonomies[connectionID]
	taxonomyLock.Unlock()
	if ok && time.Since(cached.at) < time.Minute {
		return cached.names, nil
	}
	names, err := cl.taxonomy(ctx)
	if err != nil {
		return names, err
	}
	taxonomyLock.Lock()
	defer taxonomyLock.Unlock()
	taxonomies[connectionID] = cachedTaxonomy{time.Now(), names}
	return names, nil
}

func forgetTaxonomies() {
	taxonomyLock.Lock()
	defer taxonomyLock.Unlock()
	clear(taxonomies)
}
