package paperless

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func testClient(t *testing.T, baseURL string) *client {
	t.Helper()
	cl, err := newClient(testConnection(baseURL, "test-token"))
	if err != nil {
		t.Fatal(err)
	}
	return cl
}

func codeOf(err error) string {
	var failure *core.IntegrationError
	switch {
	case err == nil:
		return "none"
	case errors.As(err, &failure):
		return failure.Code
	}
	return "other: " + err.Error()
}

func expect(t *testing.T, err error, code string) {
	t.Helper()
	if got := codeOf(err); got != code {
		t.Errorf("error code %s, want %s (%v)", got, code, err)
	}
}

func TestRequests(t *testing.T) {
	f := newFake(t)
	cl := testClient(t, f.URL+"/")
	if _, err := cl.documents(t.Context(), documentQuery{pageSize: 25}); err != nil {
		t.Fatal(err)
	}
	first := f.requests[0]
	if got := first.header.Get("Authorization") + " " + first.header.Get("Accept"); got != "Token test-token application/json; version=9" {
		t.Error(got)
	}
	if first.path != "/api/documents/" || first.query.Get("fields") == "" || strings.Contains(first.query.Get("fields"), "content") {
		t.Error(first.path, first.query)
	}

	// A 406 is retried once with the other version, which is remembered.
	f.accepted = []int{10}
	f.forget()
	cl.documents(t.Context(), documentQuery{pageSize: 25})
	cl.documents(t.Context(), documentQuery{pageSize: 25})
	if len(f.requests) != 3 || cl.version != 10 {
		t.Error(len(f.requests), cl.version)
	}
	f.accepted = []int{}
	_, err := cl.documents(t.Context(), documentQuery{pageSize: 25})
	expect(t, err, "version")
	f.accepted = []int{9, 10}

	for status, code := range map[int]string{400: "bad_request", 403: "forbidden", 404: "not_found", 429: "server", 500: "server"} {
		f.failNext("tags", status)
		_, err := all[tag](t.Context(), cl, "tags")
		expect(t, err, code)
	}

	f.redirect = true
	f.forget()
	_, err = cl.settings(t.Context())
	expect(t, err, "redirect")
	if len(f.requests) != 1 {
		t.Error("a redirect was followed")
	}
	f.redirect = false

	f.delay = 200 * time.Millisecond
	cl.timeout = 30 * time.Millisecond
	_, err = cl.settings(t.Context())
	expect(t, err, "timeout")
	f.delay, cl.timeout = 0, time.Second

	f.add(fakeDoc{ID: 1})
	cl.maxJSON = 20
	_, err = cl.documents(t.Context(), documentQuery{pageSize: 25})
	expect(t, err, "too_large")
	cl.maxJSON = 1 << 20

	cl.token = "wrong"
	_, err = cl.settings(t.Context())
	expect(t, err, "unauthorized")
	if strings.Contains(err.Error(), "wrong") {
		t.Error("the message quotes the token")
	}

	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	_, err = testClient(t, gone.URL).settings(t.Context())
	expect(t, err, "network")
}

func TestAddressAndToken(t *testing.T) {
	for _, bad := range []string{"ftp://p.example.org", "file:///etc/passwd", "https://user:pw@p.example.org", "not a url", ""} {
		_, err := newClient(testConnection(bad, "x"))
		expect(t, err, "invalid_url")
	}
	for _, token := range []string{"", "a b", "x\r\nHost: evil", "tok\x00", strings.Repeat("a", 4097)} {
		_, err := newClient(testConnection("https://p.example.org", token))
		expect(t, err, "unauthorized")
		if strings.Contains(err.Error(), "evil") {
			t.Error("the message quotes the token")
		}
	}
}

func TestCertificates(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { reply(w, 200, map[string]any{}) }))
	defer server.Close()
	_, err := testClient(t, server.URL).settings(t.Context())
	expect(t, err, "tls")
	conn := testConnection(server.URL, "test-token")
	conn.AllowInsecureTLS = true
	cl, err := newClient(conn)
	if err != nil {
		t.Fatal(err)
	}
	_, err = cl.settings(t.Context())
	expect(t, err, "none")
}

func TestPagination(t *testing.T) {
	f := newFake(t)
	for id := range int64(5) {
		f.add(fakeDoc{ID: id + 1})
	}
	f.pageSize, f.wrongHost = 2, true
	cl := testClient(t, f.URL)
	got, err := all[document](t.Context(), cl, "documents")
	if err != nil || len(got) != 5 || len(f.requests) != 3 {
		t.Fatal(len(got), len(f.requests), err)
	}

	stuck := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]any{"next": "?page_size=100", "results": []any{}})
	}))
	defer stuck.Close()
	_, err = all[document](t.Context(), testClient(t, stuck.URL), "documents")
	expect(t, err, "invalid_response")
}

func TestShapes(t *testing.T) {
	f := newFake(t)
	cl := testClient(t, f.URL)
	f.tags = []map[string]any{{"id": 1}}
	_, err := all[tag](t.Context(), cl, "tags")
	expect(t, err, "invalid_response")
	if !strings.Contains(err.Error(), "unexpected shape at results.0.name") {
		t.Error(err)
	}
	f.tags = []map[string]any{{"id": "one", "name": "x"}}
	_, err = all[tag](t.Context(), cl, "tags")
	if err == nil || !strings.Contains(err.Error(), "unexpected shape at results.0.id") {
		t.Error(err)
	}
}

func TestFiles(t *testing.T) {
	f := newFake(t)
	pdf := []byte("%PDF-1.4\nsynthetic\n%%EOF")
	f.add(fakeDoc{ID: 1, Original: pdf})
	f.add(fakeDoc{ID: 2, Original: pdf, ContentType: "text/html; charset=utf-8", Disposition: `attachment; filename="../../etc/pass\"wd.pdf"`})
	f.add(fakeDoc{ID: 3, Original: pdf, ContentType: "image/svg+xml", Disposition: "attachment; filename*=UTF-8''Rechnung%20K%C3%BCche.pdf"})
	f.add(fakeDoc{ID: 4, Original: make([]byte, 400), Disposition: "attachment"})
	f.add(fakeDoc{ID: 5})
	cl := testClient(t, f.URL)

	read := func(id int64, kind string, original bool) (*core.DocumentFile, []byte, error) {
		file, err := cl.file(t.Context(), id, kind, original)
		if err != nil {
			return nil, nil, err
		}
		defer file.Body.Close()
		data, err := io.ReadAll(file.Body)
		return file, data, err
	}
	file, data, err := read(1, "preview", false)
	if err != nil || file.ContentType != "application/pdf" || !file.InlineSafe || file.Filename != "doc-1.pdf" ||
		file.Size == nil || *file.Size != int64(len(pdf)) || string(data) != string(pdf) {
		t.Fatal(file, err)
	}
	if file, _, _ = read(1, "thumb", false); file.ContentType != "image/webp" || !file.InlineSafe {
		t.Error(file.ContentType)
	}
	read(1, "download", true)
	if last := f.requests[len(f.requests)-1]; last.query.Get("original") != "true" || last.header.Get("Accept") != "*/*" {
		t.Error(last.query)
	}
	for id, name := range map[int64]string{2: `_.._etc_pass_wd.pdf`, 3: "Rechnung Küche.pdf", 4: "document-4"} {
		file, _, err := read(id, "download", false)
		if err != nil || file.Filename != name {
			t.Error(id, file, err)
		}
		if id != 4 && (file.ContentType != "application/octet-stream" || file.InlineSafe) {
			t.Error(id, file.ContentType)
		}
	}
	_, _, err = read(5, "preview", false)
	expect(t, err, "not_found")
	_, _, err = read(42, "preview", false)
	expect(t, err, "not_found")

	cl.maxDownload = 250
	_, _, err = read(4, "download", false)
	expect(t, err, "too_large")
	f.download = "chunked"
	file, _, err = read(4, "download", false)
	expect(t, err, "too_large")
	if file.Size != nil {
		t.Error("a size without a length")
	}

	f.download, cl.maxDownload, cl.downloadTimeout = "stall", 1<<20, 150*time.Millisecond
	_, _, err = read(4, "download", false)
	expect(t, err, "timeout")
}

func upload(content, filename string) core.UploadRequest {
	return core.UploadRequest{Open: func() (io.ReadCloser, error) { return io.NopCloser(strings.NewReader(content)), nil },
		Size: int64(len(content)), Filename: filename, ContentType: "application/pdf", Title: "Washer manual"}
}

func TestUploadAndTasks(t *testing.T) {
	f := newFake(t)
	cl := testClient(t, f.URL)
	config := contract.DocumentProviderConfig{UploadTagIDs: []int64{3, 4}, UploadCorrespondentID: schema.Some(int64(5)),
		UploadStoragePathID: schema.Some(int64(7))}
	// The file is sent again when the version has to change.
	f.accepted = []int{10}
	id, err := cl.upload(t.Context(), config, upload("%PDF-1.4 synthetic", "../../x/y.pdf"))
	if err != nil || len(f.uploads) != 1 {
		t.Fatal(err, len(f.uploads))
	}
	got := f.uploads[0]
	if got.fileName != "_.._x_y.pdf" && got.fileName != "y.pdf" || got.fileType != "application/pdf" || got.size != 18 ||
		got.fields.Get("title") != "Washer manual" || !slices.Equal(got.fields["tags"], []string{"3", "4"}) ||
		got.fields.Get("correspondent") != "5" || got.fields.Get("storage_path") != "7" {
		t.Errorf("%+v", got)
	}

	_, err = cl.upload(t.Context(), config, upload("", "a"))
	expect(t, err, "invalid_input")
	cl.maxUpload = 5
	_, err = cl.upload(t.Context(), config, upload("123456", "a"))
	expect(t, err, "too_large")
	cl.maxUpload = 1 << 20
	f.failNext("post_document", 400)
	_, err = cl.upload(t.Context(), config, upload("x", "a"))
	expect(t, err, "bad_request")

	for _, shape := range []string{"v9", "v10"} {
		f.taskShape, f.taskSteps, f.polls = shape, []string{"missing", "pending", "started", "success"}, map[string]int{}
		done, err := cl.waitForTask(t.Context(), id, time.Second, time.Millisecond)
		if err != nil || done.status != "success" || done.documentID == nil || *done.documentID != 900 || f.polls[id] != 4 {
			t.Error(shape, done, err, f.polls[id])
		}
		for step, duplicate := range map[string]bool{"duplicate": true, "failure": false} {
			f.taskSteps = []string{step}
			done, err := cl.waitForTask(t.Context(), id, time.Second, time.Millisecond)
			if err != nil || done.status != "failure" || done.documentID != nil || (done.duplicateOf != nil) != duplicate ||
				duplicate && *done.duplicateOf != 7 {
				t.Error(shape, step, done, err)
			}
		}
	}
	f.taskSteps = []string{"pending"}
	_, err = cl.waitForTask(t.Context(), id, 30*time.Millisecond, 10*time.Millisecond)
	expect(t, err, "timeout")
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	_, err = cl.waitForTask(cancelled, id, time.Second, time.Millisecond)
	expect(t, err, "timeout")
}

func TestShare(t *testing.T) {
	f := newFake(t)
	f.add(fakeDoc{ID: 1, Owner: new(int64(1))})
	f.add(fakeDoc{ID: 2, Owner: new(int64(8))})
	cl := testClient(t, f.URL)
	if err := cl.share(t.Context(), 1, new(int64(1)), []int64{2, 3}); err != nil {
		t.Fatal(err)
	}
	const want = `{"owner":1,"set_permissions":{"change":{"groups":[2,3],"users":[]},"view":{"groups":[2,3],"users":[]}}}`
	if body := f.to("/documents/1/", "PATCH")[0].body; !sameJSON(body, want) {
		t.Error(body)
	}
	expect(t, cl.share(t.Context(), 2, nil, []int64{2}), "forbidden")
}
