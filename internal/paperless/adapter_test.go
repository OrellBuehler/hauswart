package paperless

import (
	"context"
	"encoding/json/v2"
	"testing"
	"time"

	"github.com/orellbuehler/hauswart/internal/core"
)

func TestSettings(t *testing.T) {
	const base = "https://docs.example.org/"
	address, config, err := validate(base, map[string]any{})
	encoded, _ := json.Marshal(config)
	if err != nil || address != "https://docs.example.org" || !sameJSON(string(encoded), `{"sharedTagIds":[],"uploadTagIds":[],`+
		`"shareGroupIds":[],"receiptTagIds":[],"manualTagIds":[],"writeBackNotes":false}`) {
		t.Error(address, string(encoded), err)
	}
	const full = `{"sharedTagIds":[3,4],"warrantyFieldId":7,"warrantyExtendedFieldId":8,"uploadTagIds":[5],"uploadStoragePathId":2,` +
		`"uploadCorrespondentId":9,"shareGroupIds":[1],"receiptTagIds":[6],"manualTagIds":[10],"writeBackNotes":true,`
	var in map[string]any
	json.Unmarshal([]byte(full+`"appUrl":"https://hauswart.example.org/","somethingElse":"x"}`), &in)
	_, config, err = validate(base, in)
	encoded, _ = json.Marshal(config)
	if err != nil || !sameJSON(string(encoded), full+`"appUrl":"https://hauswart.example.org"}`) {
		t.Error(string(encoded), err)
	}

	many := make([]int, 51)
	for i := range many {
		many[i] = i + 1
	}
	for name, config := range map[string]map[string]any{
		"a tag id that is not a number": {"sharedTagIds": []string{"a"}},
		"a negative id":                 {"warrantyFieldId": -1},
		"too many ids":                  {"shareGroupIds": many},
		"the same field twice":          {"warrantyFieldId": 3, "warrantyExtendedFieldId": 3},
		"no address for the app":        {"appUrl": "hauswart"},
		"credentials in the app":        {"appUrl": "https://a:b@example.org"},
		"a flag that is not a boolean":  {"writeBackNotes": "yes"},
	} {
		_, _, err := validate(base, config)
		if code := codeOf(err); code != "invalid_input" {
			t.Error(name, code)
		}
	}
	_, _, err = validate("ftp://docs.example.org", map[string]any{})
	expect(t, err, "invalid_url")
}

func TestConnectionTest(t *testing.T) {
	f := newFake(t)
	got := test(t.Context(), testConnection(f.URL, "test-token"))
	info, _ := json.Marshal(got.Info)
	if !got.OK || !sameJSON(string(info), `{"version":"2.20.3","apiVersion":9,"user":"admin"}`) {
		t.Error(got.OK, string(info))
	}
	got = test(t.Context(), testConnection(f.URL, "wrong-token"))
	if got.OK || got.Error.Code != "unauthorized" {
		t.Errorf("%+v", got)
	}
	f.Close()
	got = test(t.Context(), testConnection(f.URL, "test-token"))
	if got.OK || got.Error.Code != "network" && got.Error.Code != "timeout" {
		t.Errorf("%+v", got)
	}
}

func TestPickers(t *testing.T) {
	f := newFake(t)
	f.tags = []map[string]any{{"id": 2, "name": "Zebra", "color": "#ff0000", "document_count": 4}, {"id": 1, "name": "Apartment"}}
	f.lists["correspondents"] = []map[string]any{{"id": 5, "name": "Example Utility", "document_count": 3}}
	f.lists["custom_fields"] = []map[string]any{{"id": 7, "name": "Warranty until", "data_type": "date"}}
	f.lists["groups"] = []map[string]any{{"id": 3, "name": "Household"}}
	f.lists["storage_paths"] = []map[string]any{{"id": 4, "name": "Apartment", "path": "apt/{title}"}}
	run := func(operation, q string) (string, error) {
		answer, err := integration.Operations[operation](t.Context(), nil, testConnection(f.URL, "test-token"), map[string]string{"q": q})
		encoded, _ := json.Marshal(answer)
		return string(encoded), err
	}
	for operation, want := range map[string]string{
		"tags": `[{"id":1,"name":"Apartment","color":null,"documentCount":null},` +
			`{"id":2,"name":"Zebra","color":"#ff0000","documentCount":4}]`,
		"correspondents": `[{"id":5,"name":"Example Utility","documentCount":3}]`,
		"custom-fields":  `[{"id":7,"name":"Warranty until","dataType":"date"}]`,
		"groups":         `[{"id":3,"name":"Household"}]`,
		"storage-paths":  `[{"id":4,"name":"Apartment","path":"apt/{title}"}]`,
	} {
		got, err := run(operation, "")
		if err != nil || !sameJSON(got, `{"items":`+want+`}`) {
			t.Error(operation, got, err)
		}
	}
	if got, _ := run("tags", "APART"); !sameJSON(got, `{"items":[{"id":1,"name":"Apartment","color":null,"documentCount":null}]}`) {
		t.Error(got)
	}
	if got, _ := run("tags", "nothing"); !sameJSON(got, `{"items":[]}`) {
		t.Error(got)
	}
	f.failNext("groups", 403)
	_, err := run("groups", "")
	expect(t, err, "forbidden")
}

func TestProvider(t *testing.T) {
	f := newFake(t)
	t.Cleanup(forgetTaxonomies)
	forgetTaxonomies()
	f.tags = []map[string]any{{"id": 1, "name": "Apartment"}}
	f.lists["correspondents"] = []map[string]any{{"id": 20, "name": "Example Shop"}}
	f.add(fakeDoc{ID: 10, Title: "Boiler manual", Tags: []int64{1}, Correspondent: new(int64(20)), Fields: map[int64]any{7: "2029-01-01"}})
	f.add(fakeDoc{ID: 11, Title: "Lease", Created: "2026-05-05"})
	conn := testConnection(f.URL, "test-token")
	conn.Config = map[string]any{"warrantyFieldId": 7, "shareGroupIds": []any{50}}
	p, ctx := provider{}, t.Context()

	found, err := p.Search(ctx, conn, core.DocumentSearch{Limit: 25})
	if err != nil || len(found) != 2 || found[0].ExternalID != 11 || *found[1].CorrespondentName != "Example Shop" ||
		found[1].TagNames[0] != "Apartment" || *found[1].WarrantyUntil != "2029-01-01" {
		t.Errorf("%+v %v", found, err)
	}
	found, _ = p.Search(ctx, conn, core.DocumentSearch{Q: "boiler", TagID: new(int64(1)), CorrespondentID: new(int64(20)), Limit: 500})
	if len(found) != 1 || f.to("/api/documents/", "")[1].query.Get("page_size") != "100" {
		t.Errorf("%+v", found)
	}
	// The taxonomy is read once for a while.
	if len(f.to("/api/tags/", "")) != 1 {
		t.Error("tags were read again")
	}

	got, err := p.Get(ctx, conn, 10)
	if err != nil || got == nil || got.Title != "Boiler manual" {
		t.Error(got, err)
	}
	if got, err = p.Get(ctx, conn, 99); err != nil || got != nil {
		t.Error(got, err)
	}
	if url := p.WebURL(conn, 10); url != f.URL+"/documents/10/details" {
		t.Error(url)
	}

	for range 2 {
		if _, err := p.AddNote(ctx, conn, 10, "Linked: boiler"); err != nil {
			t.Fatal(err)
		}
	}
	if added, err := p.AddNote(ctx, conn, 10, " Linked: boiler "); added || err != nil || len(f.docs[10].Notes) != 1 {
		t.Error(added, err, f.docs[10].Notes)
	}

	if err := p.ShareUploaded(ctx, conn, 11); err != nil || len(f.docs[11].ViewGroups) != 1 || *f.docs[11].Owner != 1 {
		t.Error(err, f.docs[11].ViewGroups)
	}
	f.forget()
	conn.Config = map[string]any{}
	if err := p.ShareUploaded(ctx, conn, 11); err != nil || len(f.to("/api/", "")) != 0 {
		t.Error("asked without a group to share with", err)
	}
}

func TestProviderUpload(t *testing.T) {
	f := newFake(t)
	timeout, poll := UploadTimeout, UploadPoll
	UploadTimeout, UploadPoll = time.Second, time.Millisecond
	t.Cleanup(func() { UploadTimeout, UploadPoll = timeout, poll })
	conn := testConnection(f.URL, "test-token")
	p := provider{}
	id, err := p.StartUpload(t.Context(), conn, upload("%PDF-1.4", "manual.pdf"))
	if err != nil {
		t.Fatal(err)
	}
	await := func(steps ...string) (core.UploadOutcome, error) {
		f.taskSteps, f.polls = steps, map[string]int{}
		return p.AwaitUpload(context.WithoutCancel(t.Context()), conn, id)
	}
	if got, err := await("pending", "success"); err != nil || got.Duplicate || *got.ExternalID != 900 {
		t.Error(got, err)
	}
	if got, err := await("duplicate"); err != nil || !got.Duplicate || *got.ExternalID != 7 {
		t.Error(got, err)
	}
	_, err = await("failure")
	expect(t, err, "consume_failed")
}
