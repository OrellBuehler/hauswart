package paperless

import (
	"context"
	"encoding/json/v2"
	"errors"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/schema"
)

var integration = core.Integration{
	Kind:         Kind,
	Capabilities: []string{"tags", "correspondents", "custom-fields", "groups", "storage-paths", "documents"},
	Validate:     validate,
	Test:         test,
	Operations: map[string]core.IntegrationOperation{
		"tags": picker("tags", func(t tag) (string, contract.ExternalTag) {
			return *t.Name, contract.ExternalTag{ID: t.ID, Name: *t.Name, Color: t.Color, DocumentCount: t.DocumentCount}
		}),
		"correspondents": picker("correspondents", func(c correspondent) (string, contract.ExternalCorrespondent) {
			return *c.Name, contract.ExternalCorrespondent{ID: c.ID, Name: *c.Name, DocumentCount: c.DocumentCount}
		}),
		"custom-fields": picker("custom_fields", func(f customField) (string, contract.ExternalCustomField) {
			return *f.Name, contract.ExternalCustomField{ID: f.ID, Name: *f.Name, DataType: *f.DataType}
		}),
		"groups": picker("groups", func(g named) (string, contract.ExternalGroup) {
			return *g.Name, contract.ExternalGroup{ID: g.ID, Name: *g.Name}
		}),
		"storage-paths": picker("storage_paths", func(p storagePath) (string, contract.ExternalStoragePath) {
			return *p.Name, contract.ExternalStoragePath{ID: p.ID, Name: *p.Name, Path: p.Path}
		}),
	},
}

// picker lists what a connection has, narrowed by the typed text and sorted by name.
func picker[T item, R any](path string, shape func(T) (string, R)) core.IntegrationOperation {
	return func(ctx context.Context, _ *app.Ctx, conn core.ResolvedConnection, query map[string]string) (any, error) {
		cl, err := newClient(conn)
		if err != nil {
			return nil, err
		}
		entries, err := all[T](ctx, cl, path)
		if err != nil {
			return nil, err
		}
		type entry struct {
			name string
			out  R
		}
		var found []entry
		wanted := strings.ToLower(query["q"])
		for _, e := range entries {
			if name, out := shape(e); strings.Contains(strings.ToLower(name), wanted) {
				found = append(found, entry{name, out})
			}
		}
		slices.SortStableFunc(found, func(a, b entry) int { return collate.Compare(a.name, b.name) })
		items := make([]R, len(found))
		for i, e := range found {
			items[i] = e.out
		}
		return map[string]any{"items": items}, nil
	}
}

func invalidSettings(message string) error {
	return &core.IntegrationError{Code: "invalid_input", Message: message}
}

// validate normalises the address and keeps only the known settings. The ids are the person's choices; whether they
// exist is not checked, the pickers offer the real ones.
func validate(baseURL string, config map[string]any) (string, map[string]any, error) {
	base, ok := netguard.BaseURL(baseURL)
	if !ok {
		return "", nil, fail("invalid_url", "")
	}
	raw, err := json.Marshal(config)
	if err != nil {
		return "", nil, err
	}
	parsed, err := schema.Stored[contract.DocumentProviderConfig](contract.DocumentProviderConfigSchema, raw, "settings")
	if err != nil {
		return "", nil, invalidSettings("The settings are not valid.")
	}
	warranty, extended := parsed.WarrantyFieldID.V, parsed.WarrantyExtendedFieldID.V
	if warranty != nil && extended != nil && *warranty == *extended {
		return "", nil, invalidSettings("The two warranty fields must be different fields.")
	}
	out := map[string]any{"sharedTagIds": parsed.SharedTagIDs, "uploadTagIds": parsed.UploadTagIDs,
		"shareGroupIds": parsed.ShareGroupIDs, "receiptTagIds": parsed.ReceiptTagIDs, "manualTagIds": parsed.ManualTagIDs,
		"writeBackNotes": parsed.WriteBackNotes}
	// A setting that is unset is left out.
	for name, id := range map[string]*int64{"warrantyFieldId": warranty, "warrantyExtendedFieldId": extended,
		"uploadStoragePathId": parsed.UploadStoragePathID.V, "uploadCorrespondentId": parsed.UploadCorrespondentID.V} {
		if id != nil {
			out[name] = *id
		}
	}
	if parsed.AppURL != nil && *parsed.AppURL != "" {
		address, ok := netguard.BaseURL(*parsed.AppURL)
		if !ok {
			return "", nil, invalidSettings("The app address must be a valid http:// or https:// address without credentials.")
		}
		out["appUrl"] = address
	}
	return base, out, nil
}

func test(ctx context.Context, conn core.ResolvedConnection) core.ConnectionTestResult {
	cl, err := newClient(conn)
	var found settings
	if err == nil {
		found, err = cl.settings(ctx)
	}
	if err != nil {
		failure, ok := errors.AsType[*core.IntegrationError](err)
		if !ok {
			failure = &core.IntegrationError{Code: "error", Message: "An unexpected error occurred.", Cause: err}
		}
		return core.ConnectionTestResult{Error: failure}
	}
	info := map[string]any{"version": nil, "apiVersion": cl.version, "user": nil}
	if cl.serverVersion != "" {
		info["version"] = cl.serverVersion
	}
	if found.User != nil {
		info["user"] = found.User.Username
	}
	return core.ConnectionTestResult{OK: true, Info: info}
}

// How long and how often a pushed file is waited for; tests shorten it.
var (
	UploadTimeout = 10 * time.Minute
	UploadPoll    = 2 * time.Second
)

// provider is Paperless as the holder of the household's documents.
type provider struct{}

func (provider) Search(ctx context.Context, conn core.ResolvedConnection, query core.DocumentSearch) ([]core.DocumentMeta, error) {
	q := documentQuery{text: query.Q, correspondent: query.CorrespondentID, ordering: "-created",
		pageSize: min(listPageSize, max(1, query.Limit))}
	if query.TagID != nil {
		q.tagsAll = []int64{*query.TagID}
	}
	return read(ctx, conn, q)
}

func read(ctx context.Context, conn core.ResolvedConnection, q documentQuery) ([]core.DocumentMeta, error) {
	cl, err := newClient(conn)
	if err != nil {
		return nil, err
	}
	documents, err := cl.documents(ctx, q)
	if err != nil {
		return nil, err
	}
	names, err := cl.taxonomyOf(ctx, conn.ID)
	if err != nil {
		return nil, err
	}
	return metas(documents, names, core.DocumentConfig(conn.Config)), nil
}

func metas(documents []document, names taxonomy, config contract.DocumentProviderConfig) []core.DocumentMeta {
	out := make([]core.DocumentMeta, len(documents))
	for i, d := range documents {
		out[i] = d.meta(names, config.WarrantyFieldID.V, config.WarrantyExtendedFieldID.V)
	}
	return out
}

// Get asks for a list filtered by the id: it answers with nothing (not an error) for a document the account cannot see.
func (provider) Get(ctx context.Context, conn core.ResolvedConnection, externalID int64) (*core.DocumentMeta, error) {
	found, err := read(ctx, conn, documentQuery{idIn: []int64{externalID}, pageSize: 1})
	for _, m := range found {
		if m.ExternalID == externalID {
			return &m, err
		}
	}
	return nil, err
}

func (provider) OpenFile(ctx context.Context, conn core.ResolvedConnection, externalID int64, kind string, original bool) (*core.DocumentFile, error) {
	cl, err := newClient(conn)
	if err != nil {
		return nil, err
	}
	return cl.file(ctx, externalID, kind, original)
}

func (provider) WebURL(conn core.ResolvedConnection, externalID int64) string {
	base, _ := netguard.BaseURL(conn.BaseURL)
	return base + "/documents/" + strconv.FormatInt(externalID, 10) + "/details"
}

func (provider) StartUpload(ctx context.Context, conn core.ResolvedConnection, request core.UploadRequest) (string, error) {
	cl, err := newClient(conn)
	if err != nil {
		return "", err
	}
	return cl.upload(ctx, core.DocumentConfig(conn.Config), request)
}

func (provider) AwaitUpload(ctx context.Context, conn core.ResolvedConnection, id string) (core.UploadOutcome, error) {
	var out core.UploadOutcome
	cl, err := newClient(conn)
	if err != nil {
		return out, err
	}
	finished, err := cl.waitForTask(ctx, id, UploadTimeout, UploadPoll)
	switch {
	case err != nil:
		return out, err
	case finished.status == "success" && finished.documentID == nil:
		return out, &core.IntegrationError{Code: "invalid_response", Message: "Paperless did not say which document it created."}
	case finished.status == "success":
		out.ExternalID = finished.documentID
	case finished.duplicateOf != nil:
		out.Duplicate, out.ExternalID = true, finished.duplicateOf
	default:
		return out, &core.IntegrationError{Code: "consume_failed", Message: "Paperless could not process the file."}
	}
	return out, nil
}

func (provider) ShareUploaded(ctx context.Context, conn core.ResolvedConnection, externalID int64) error {
	groups := core.DocumentConfig(conn.Config).ShareGroupIDs
	if len(groups) == 0 {
		return nil
	}
	cl, err := newClient(conn)
	if err != nil {
		return err
	}
	found, err := cl.settings(ctx)
	if err != nil {
		return err
	}
	var owner *int64
	if found.User != nil {
		owner = &found.User.ID
	}
	return cl.share(ctx, externalID, owner, groups)
}

// Notes of one document are written one after the other, so the same note is never added twice at once.
var (
	noteLocksLock sync.Mutex
	noteLocks     = map[string]*noteLock{}
)

type noteLock struct {
	sync.Mutex
	users int
}

func lockNotes(key string) (unlock func()) {
	noteLocksLock.Lock()
	lock := noteLocks[key]
	if lock == nil {
		lock = &noteLock{}
		noteLocks[key] = lock
	}
	lock.users++
	noteLocksLock.Unlock()
	lock.Lock()
	return func() {
		lock.Unlock()
		noteLocksLock.Lock()
		defer noteLocksLock.Unlock()
		if lock.users--; lock.users == 0 {
			delete(noteLocks, key)
		}
	}
}

func (provider) AddNote(ctx context.Context, conn core.ResolvedConnection, externalID int64, text string) (bool, error) {
	cl, err := newClient(conn)
	if err != nil {
		return false, err
	}
	defer lockNotes(conn.ID + ":" + strconv.FormatInt(externalID, 10))()
	notes, err := cl.notes(ctx, externalID)
	if err != nil {
		return false, err
	}
	for _, n := range notes {
		if js.Trim(*n.Note) == js.Trim(text) {
			return false, nil
		}
	}
	return true, cl.addNote(ctx, externalID, text)
}
