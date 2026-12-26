package paperless

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

// recordedDocument is a document as TypeScript parsed it.
type recordedDocument struct {
	ID            int64   `json:"id"`
	Title         *string `json:"title"`
	Created       *string `json:"created"`
	CreatedDate   *string `json:"createdDate"`
	Modified      *string `json:"modified"`
	Correspondent *int64  `json:"correspondent"`
	Tags          []int64 `json:"tags"`
	MimeType      *string `json:"mimeType"`
	PageCount     *int64  `json:"pageCount"`
	NoteCount     int     `json:"noteCount"`
	CustomFields  []struct {
		Field int64          `json:"field"`
		Value jsontext.Value `json:"value"`
	} `json:"customFields"`
}

func (r recordedDocument) document() document {
	d := document{ID: r.ID, Title: r.Title, Created: r.Created, CreatedDate: r.CreatedDate, Modified: r.Modified,
		Correspondent: r.Correspondent, Tags: r.Tags, MimeType: r.MimeType, PageCount: r.PageCount, CustomFields: r.CustomFields}
	d.Notes = make([]struct {
		ID *int64 `json:"id"`
	}, r.NoteCount)
	return d
}

type recordedNames struct {
	Entries [][2]jsontext.Value `json:"$map"`
}

func TestPureFunctionsAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/paperless.json.gz", map[string]any{
		"normalizeBaseUrl": func(input string) (string, error) {
			cl, err := newClient(testConnection(input, "token"))
			if err != nil {
				return "", err
			}
			return cl.base, nil
		},
		"sanitizeFilename":        sanitizeFilename,
		"filenameFromDisposition": filenameFromDisposition,
		"customFieldDate": func(d recordedDocument, field int64) *string {
			return d.document().customDate(&field)
		},
		"interpretTask": func(raw rawTask) any {
			out := interpret(raw)
			return map[string]any{"status": out.status, "documentId": out.documentID, "duplicateOf": out.duplicateOf}
		},
		"toExternalMeta": func(d recordedDocument, names struct {
			Tags           recordedNames `json:"tags"`
			Correspondents recordedNames `json:"correspondents"`
		}, config struct {
			Warranty *int64 `json:"warrantyFieldId"`
			Extended *int64 `json:"warrantyExtendedFieldId"`
		}) any {
			m := d.document().meta(taxonomy{namesOf(t, names.Tags), namesOf(t, names.Correspondents)}, config.Warranty, config.Extended)
			return map[string]any{"externalId": m.ExternalID, "title": m.Title, "createdDate": m.CreatedDate, "modifiedAt": m.ModifiedAt,
				"correspondentId": m.CorrespondentID, "correspondentName": m.CorrespondentName, "tagIds": m.TagIDs, "tagNames": m.TagNames,
				"mimeType": m.MimeType, "pageCount": m.PageCount, "noteCount": m.NoteCount, "warrantyUntil": m.WarrantyUntil,
				"warrantyExtendedUntil": m.WarrantyExtendedUntil}
		},
		"validateInput": func(in struct {
			BaseURL string         `json:"baseUrl"`
			Config  map[string]any `json:"config"`
		}) (any, error) {
			base, config, err := validate(in.BaseURL, in.Config)
			return map[string]any{"baseUrl": base, "config": config}, err
		},
	},
		// These talk to Paperless or keep what it said; the tests against the fake server cover them.
		"syncAll", "syncConnection", "loadTaxonomy", "taxonomyOf", "clearTaxonomyCache")
}

func namesOf(t *testing.T, recorded recordedNames) map[int64]string {
	out := map[int64]string{}
	for _, e := range recorded.Entries {
		var id int64
		var name string
		if err := json.Unmarshal(e[0], &id); err != nil {
			t.Error(err)
		}
		if err := json.Unmarshal(e[1], &name); err != nil {
			t.Error(err)
		}
		out[id] = name
	}
	return out
}
