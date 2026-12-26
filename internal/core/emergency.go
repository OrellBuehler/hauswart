package core

// What a member needs in an emergency, in one read and on one sheet: the emergency and rules pages, the emergency
// contacts, the devices marked for the emergency page with their pinned hints and the insurance policies marked for it.
// Guest links never show policies.

import (
	"cmp"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/markdown"
	"github.com/orellbuehler/hauswart/internal/pdf"
	"github.com/orellbuehler/hauswart/internal/row"
)

type emergencyAsset struct {
	ID, Name    string
	RoomName    *string
	PinnedHints []row.AssetHint
}

type emergencyRecord struct {
	HouseholdName string
	Pages         []row.DocPage
	Contacts      []row.Contact
	Assets        []emergencyAsset
	Insurance     []contract.EmergencyInsurance
}

func getEmergency(c *app.Ctx) (out emergencyRecord, err error) {
	out.Pages, err = db.List[row.DocPage](c.DB, `WHERE archived_at IS NULL AND section IN ('emergency', 'rules')
		ORDER BY section, pinned DESC, sort_order, title, id`)
	if err != nil {
		return out, err
	}
	out.Contacts, err = db.List[row.Contact](c.DB, "WHERE emergency = 1 ORDER BY sort_order, name, id")
	if err != nil {
		return out, err
	}
	type asset struct {
		ID, Name string
		RoomName *string
	}
	assets, err := db.Query[asset](c.DB, `SELECT a.id, a.name, r.name FROM assets a LEFT JOIN rooms r ON r.id = a.room_id
		WHERE a.archived_at IS NULL AND a.show_on_emergency = 1 ORDER BY a.name, a.id`)
	if err != nil {
		return out, err
	}
	hints, err := db.List[row.AssetHint](c.DB, `WHERE pinned = 1 AND asset_id IN
		(SELECT id FROM assets WHERE archived_at IS NULL AND show_on_emergency = 1) ORDER BY sort_order, created_at, id`)
	if err != nil {
		return out, err
	}
	out.Assets = mapSlice(assets, func(a asset) emergencyAsset {
		pinned := slices.DeleteFunc(slices.Clone(hints), func(h row.AssetHint) bool { return h.AssetID != a.ID })
		return emergencyAsset{ID: a.ID, Name: a.Name, RoomName: a.RoomName, PinnedHints: pinned}
	})
	out.Insurance, err = db.Query[contract.EmergencyInsurance](c.DB, `SELECT p.id, p.title, p.type, k.name, k.phone,
		p.policy_number, p.assistance_phone FROM insurance_policies p LEFT JOIN contacts k ON k.id = p.insurer_contact_id
		WHERE p.archived_at IS NULL AND p.show_on_emergency = 1 ORDER BY p.title, p.id`)
	if err != nil {
		return out, err
	}
	household, err := GetHousehold(c)
	out.HouseholdName = household.Name
	return out, err
}

// GetEmergency is the emergency page. Members see everything, secret blocks included.
func GetEmergency(c *app.Ctx) (contract.Emergency, error) {
	r, err := getEmergency(c)
	return contract.Emergency{
		Household: contract.EmergencyHousehold{Name: r.HouseholdName},
		Pages: mapSlice(r.Pages, func(p row.DocPage) contract.EmergencyPage {
			out := wire[contract.EmergencyPage](p, "RenderedHTML")
			out.RenderedHTML = p.RenderedHTMLMember
			return out
		}),
		Contacts: mapSlice(r.Contacts, contactDetail),
		Assets: mapSlice(r.Assets, func(a emergencyAsset) contract.EmergencyAsset {
			return contract.EmergencyAsset{ID: a.ID, Name: a.Name, RoomName: a.RoomName,
				PinnedHints: mapSlice(a.PinnedHints, func(h row.AssetHint) contract.EmergencyHint { return wire[contract.EmergencyHint](h) })}
		}),
		Insurance: r.Insurance,
	}, err
}

var (
	htmlHeading = regexp.MustCompile(`(?i)<h[1-6][^>]*>([\s\S]*?)</h[1-6]>`)
	htmlItem    = regexp.MustCompile(`(?i)<li[^>]*>`)
	htmlBreak   = regexp.MustCompile(`(?i)<br\s*/?>`)
	htmlCellEnd = regexp.MustCompile(`(?i)</(td|th)>`)
	htmlBlock   = regexp.MustCompile(`(?i)</(p|div|ul|ol|table|tr|blockquote|pre)>`)
	htmlTag     = regexp.MustCompile(`<[^>]+>`)
	cellRest    = regexp.MustCompile(`(?m) \| $`)
	paragraphs  = regexp.MustCompile(`\n{2,}`)
)

// htmlToBlocks is the sanitised HTML of one document as paragraphs of plain text: headings in bold, list items with a
// bullet, table cells separated by bars. The HTML comes from the renderer, so only its small tag set occurs.
func htmlToBlocks(html string) []pdf.Text {
	const heading, endHeading = "\x01", "\x02"
	html = htmlHeading.ReplaceAllString(html, "\n\n"+heading+"${1}"+endHeading+"\n\n")
	html = htmlItem.ReplaceAllString(html, "\n• ")
	html = htmlBreak.ReplaceAllString(html, "\n")
	html = htmlCellEnd.ReplaceAllString(html, " | ")
	html = htmlBlock.ReplaceAllString(html, "\n\n")
	// Repeated until nothing is left, so removing one tag cannot join the pieces of another.
	for previous := ""; previous != html; {
		previous, html = html, htmlTag.ReplaceAllString(html, "")
	}
	var out []pdf.Text
	for _, part := range paragraphs.Split(markdown.DecodeEntities(html), -1) {
		part = js.Trim(cellRest.ReplaceAllString(part, ""))
		switch {
		case part == "":
		case strings.HasPrefix(part, heading):
			part = strings.Replace(strings.Replace(part, heading, "", 1), endHeading, "", 1)
			out = append(out, pdf.Text{Text: js.Trim(part), Bold: true, Above: 6, Below: 2})
		default:
			out = append(out, pdf.Text{Text: part, Below: 4})
		}
	}
	return out
}

// emergencyBlocks is one text on the sheet: as members read it, or as guests do, without the secrets.
func emergencyBlocks(md string, secrets bool) ([]pdf.Text, error) {
	html, err := markdown.Render(md, markdown.Options{Secrets: secrets})
	if err != nil {
		return nil, markdownError(err)
	}
	return htmlToBlocks(html), nil
}

// emergencyDocument is what goes on the sheet, apart from its rendering so that tests can read it.
func emergencyDocument(c *app.Ctx, locale string, secrets bool) (blocks []pdf.Block, err error) {
	t := func(key string, args ...i18n.Args) string { return i18n.T(locale, "emergency_pdf_"+key, args...) }
	record, err := getEmergency(c)
	if err != nil {
		return nil, err
	}
	add := func(b ...pdf.Block) { blocks = append(blocks, b...) }
	section := func(key string) {
		add(pdf.Text{Text: t(key), Size: 13, Bold: true, Above: 16, Below: 6, KeepWithNext: true})
	}
	empty := func() { add(pdf.Text{Text: t("empty"), Color: pdf.Muted}) }
	table := func(widths []float64, columns []string, rows [][]pdf.Cell) {
		head := mapSlice(columns, func(column string) string { return t("col_" + column) })
		add(pdf.Table{Widths: widths, Head: head, Rows: rows})
	}
	dash := func(s *string) pdf.Cell { return pdfCell(or(s, "–")) }

	add(pdf.Text{Text: t("title"), Size: 18, Bold: true}, pdf.Text{Text: record.HouseholdName, Color: pdf.Muted, Above: 2})
	if secrets {
		add(pdf.Notice{
			{Text: t("confidential_title"), Size: 14, Bold: true, Color: pdf.Red},
			{Text: t("confidential_text"), Color: pdf.Red, Above: 2},
		})
	}

	section("contacts")
	if len(record.Contacts) == 0 {
		empty()
	} else {
		table([]float64{130, 110, 100, 0}, []string{"name", "company", "phone", "email"},
			mapSlice(record.Contacts, func(k row.Contact) []pdf.Cell {
				return []pdf.Cell{{{Text: k.Name, Bold: true}}, dash(k.Company), dash(k.Phone), dash(k.Email)}
			}))
	}

	if len(record.Insurance) > 0 {
		section("insurance")
		table([]float64{110, 130, 100, 0}, []string{"insurance", "insurer", "policy_number", "assistance"},
			mapSlice(record.Insurance, func(p contract.EmergencyInsurance) []pdf.Cell {
				insurer := slices.DeleteFunc([]string{or(p.InsurerName, ""), or(p.InsurerPhone, "")},
					func(s string) bool { return s == "" })
				return []pdf.Cell{{{Text: p.Title, Bold: true}}, pdfCell(cmp.Or(strings.Join(insurer, "\n"), "–")),
					dash(p.PolicyNumber), dash(p.AssistancePhone)}
			}))
	}

	section("places")
	if len(record.Assets) == 0 {
		empty()
	}
	for _, asset := range record.Assets {
		add(pdf.Text{Text: asset.Name, Bold: true, Above: 6, KeepWithNext: true})
		if room := or(asset.RoomName, ""); room != "" {
			add(pdf.Text{Text: t("in_room", i18n.Args{"room": room}), Size: 9, Color: pdf.Muted})
		}
		for _, hint := range asset.PinnedHints {
			add(pdf.Text{Text: hint.Title, Size: 9, Bold: true, Above: 3, Inset: 8})
			texts, err := emergencyBlocks(hint.BodyMd, secrets)
			if err != nil {
				return nil, err
			}
			for _, text := range texts {
				text.Inset = 8
				add(text)
			}
		}
	}

	section("pages")
	if len(record.Pages) == 0 {
		empty()
	}
	for _, page := range record.Pages {
		add(pdf.Text{Text: page.Title, Size: 12, Bold: true, Above: 10, Below: 3, KeepWithNext: true})
		texts, err := emergencyBlocks(page.BodyMd, secrets)
		if err != nil {
			return nil, err
		}
		for _, text := range texts {
			add(text)
		}
	}
	return blocks, nil
}

// ExportEmergency is the emergency sheet as a PDF in the caller's language; secrets only on request.
func ExportEmergency(c *app.Ctx, q contract.ExportEmergencyQuery) (contract.Binary, error) {
	locale := ""
	if c.User != nil {
		locale = c.User.Locale
	}
	locale = i18n.Locale(locale)
	secrets := or(q.IncludeSecrets, false)
	blocks, err := emergencyDocument(c, locale, secrets)
	if err != nil {
		return contract.Binary{}, err
	}
	zone, err := dates.Zone(config.TimeZone())
	if err != nil {
		return contract.Binary{}, err
	}
	t := func(key string, args ...i18n.Args) string { return i18n.T(locale, "emergency_pdf_"+key, args...) }
	footer := t("generated", i18n.Args{"date": time.UnixMilli(c.Now).In(zone).Format(pdfLayouts[locale].day)})
	if secrets {
		footer = t("confidential_footer") + " · " + footer
	}
	body, err := pdf.Doc{
		Title:      t("title"),
		Date:       c.Today,
		FooterLeft: footer,
		FooterPage: func(page, pages int) string { return t("page", i18n.Args{"page": page, "pages": pages}) },
		Blocks:     blocks,
	}.Render()
	return contract.Binary{Status: http.StatusOK, Body: body, Header: http.Header{
		"Content-Type":        {"application/pdf"},
		"Content-Disposition": {`attachment; filename="emergency-` + c.Today + `.pdf"`},
		"Cache-Control":       {"no-store"},
	}}, err
}
