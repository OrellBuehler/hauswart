package core

// The defect list for the handover: an overview table, then each defect with its history.

import (
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/pdf"
	"github.com/orellbuehler/hauswart/internal/row"
)

// pdfLayouts are how de-CH and en-GB write a date and a short time of day.
var pdfLayouts = map[string]struct{ day, stamp string }{
	"de": {"02.01.2006", "02.01.06, 15:04"},
	"en": {"02/01/2006", "02/01/2006, 15:04"},
}

// pdfDay writes a `YYYY-MM-DD` date, "–" for none.
func pdfDay(date *string, locale string) string {
	if date == nil || *date == "" {
		return "–"
	}
	t, err := time.Parse(time.DateOnly, *date)
	if err != nil {
		return *date
	}
	return t.Format(pdfLayouts[locale].day)
}

// What JavaScript's `\s` matches.
const jsSpace = `[\t\n\v\f\r\p{Z}\x{feff}]`

var (
	fenceMark   = regexp.MustCompile("```[^\n]*\n?")
	headingMark = regexp.MustCompile(`(?m)^` + jsSpace + `{0,3}#{1,6}` + jsSpace + `+`)
	linkMark    = regexp.MustCompile(`!?\[([^\]]*)\]\(([^)]*)\)`)
	codeMark    = regexp.MustCompile("`([^`\n]+)`")
	quoteMark   = regexp.MustCompile(`(?m)^` + jsSpace + `*>` + jsSpace + `?`)
)

func isJSSpace(r rune) bool { return unicode.Is(unicode.Z, r) || r >= '\t' && r <= '\r' || r == 0xfeff }

// unpaired removes marks that stand in pairs around a text on one line (`**bold**`, `~~struck~~`): the text must not
// begin or end with a space, and may be 1001 characters long, which keeps the time linear.
func unpaired(s string, marks ...string) string {
	var out strings.Builder
	done := 0
	for i := 0; i < len(s); i++ {
		for _, mark := range marks {
			if !strings.HasPrefix(s[i:], mark) {
				continue
			}
			if end := closing(s, i+len(mark), mark); end >= 0 {
				out.WriteString(s[done:i])
				out.WriteString(s[i+len(mark) : end])
				done = end + len(mark)
				i = done - 1
			}
			break
		}
	}
	out.WriteString(s[done:])
	return out.String()
}

// closing is where the nearest closing mark of a text that starts at from stands, -1 when there is none.
func closing(s string, from int, mark string) int {
	if first, size := utf8.DecodeRuneInString(s[from:]); size == 0 || isJSSpace(first) {
		return -1
	}
	length := 0
	for i, r := range s[from:] {
		if r == '\n' {
			break
		}
		length += utf16.RuneLen(r)
		if length > 1001 {
			break
		}
		if end := from + i + utf8.RuneLen(r); !isJSSpace(r) && strings.HasPrefix(s[end:], mark) {
			return end
		}
	}
	return -1
}

func wordByte(b byte) bool {
	return b == '_' || b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

// unemphasized removes `*italic*` and `_italic_`; a mark inside a word stays.
func unemphasized(s string) string {
	var out strings.Builder
	done := 0
	for i := 0; i < len(s); i++ {
		mark := s[i]
		if mark != '*' && mark != '_' || i > 0 && (wordByte(s[i-1]) || s[i-1] == '*') {
			continue
		}
		length := strings.IndexAny(s[i+1:], "*_\n")
		end := i + 1 + length
		if length <= 0 || s[end] != mark || end+1 < len(s) && (wordByte(s[end+1]) || s[end+1] == '*') {
			continue
		}
		first, _ := utf8.DecodeRuneInString(s[i+1 : end])
		last, _ := utf8.DecodeLastRuneInString(s[i+1 : end])
		if isJSSpace(first) || isJSSpace(last) {
			continue
		}
		out.WriteString(s[done:i])
		out.WriteString(s[i+1 : end])
		done = end + 1
		i = end
	}
	out.WriteString(s[done:])
	return out.String()
}

// plainText is Markdown as it reads once the markers are gone. Only paired marks go, so `snake_case`, the `_` in an
// address and `2 * 3` come out as typed.
func plainText(md string) string {
	md = fenceMark.ReplaceAllString(md, "")
	md = headingMark.ReplaceAllString(md, "")
	md = linkMark.ReplaceAllString(md, "${1} (${2})")
	md = unpaired(md, "**", "__")
	md = unemphasized(md)
	md = unpaired(md, "~~")
	md = codeMark.ReplaceAllString(md, "${1}")
	return js.Trim(quoteMark.ReplaceAllString(md, ""))
}

func pdfCell(text string) pdf.Cell { return pdf.Cell{{Text: text}} }

// defectDocument is the sheet, apart from its rendering so that tests can read what goes on it.
func defectDocument(c *app.Ctx, q contract.ExportDefectsQuery, locale string) (doc pdf.Doc, err error) {
	locale = i18n.Locale(locale)
	t := func(key string, args ...i18n.Args) string { return i18n.T(locale, key, args...) }
	status := func(s string) string { return t("defect_pdf_status_" + s) }
	zone, err := dates.Zone(config.TimeZone())
	if err != nil {
		return doc, err
	}
	household, err := GetHousehold(c)
	if err != nil {
		return doc, err
	}
	defects, err := selectAllDefects(c, contract.ListDefectsQuery{Status: q.Status, RoomID: q.RoomID})
	if err != nil {
		return doc, err
	}

	blocks := []pdf.Block{
		pdf.Text{Text: t("defect_pdf_title"), Size: 18, Bold: true},
		pdf.Text{Text: household.Name, Color: pdf.Muted, Above: 2},
	}
	var filter []string
	if q.Status != nil {
		filter = append(filter, status(*q.Status))
	}
	if q.RoomID != nil {
		room, err := db.Get[row.Room](c.DB, *q.RoomID)
		if err != nil {
			return doc, err
		}
		if room != nil {
			filter = append(filter, room.Name)
		}
	}
	if len(filter) > 0 {
		label := t("defect_pdf_filter", i18n.Args{"filter": strings.Join(filter, ", ")})
		blocks = append(blocks, pdf.Text{Text: label, Size: 9, Color: pdf.Muted})
	}
	blocks = append(blocks, pdf.Text{Above: 6})

	overview := pdf.Table{Widths: []float64{26, 80, 0, 50, 50, 50, 56}}
	for _, column := range []string{"nr", "location", "description", "discovered", "reported", "deadline", "status"} {
		overview.Head = append(overview.Head, t("defect_pdf_col_"+column))
	}
	var details []pdf.Block
	for _, d := range defects {
		var location pdf.Cell
		var places []string
		if name := or(d.RoomName, ""); name != "" {
			location = append(location, pdf.Text{Text: name})
			places = append(places, name)
		}
		if name := or(d.AssetName, ""); name != "" {
			location = append(location, pdf.Text{Text: name, Color: pdf.Muted})
			places = append(places, name)
		}
		if location == nil {
			location = pdfCell("–")
		}
		overview.Rows = append(overview.Rows, []pdf.Cell{
			pdfCell(strconv.FormatInt(d.Number, 10)), location, {{Text: d.Title, Bold: true}},
			pdfCell(pdfDay(&d.DiscoveredOn, locale)), pdfCell(pdfDay(d.ReportedOn, locale)),
			pdfCell(pdfDay(d.DeadlineDate, locale)), pdfCell(status(d.Status)),
		})

		heading := t("defect_pdf_heading", i18n.Args{"number": d.Number, "title": d.Title})
		details = append(details, pdf.Text{Text: heading, Size: 12, Bold: true, Above: 18, Below: 4, KeepWithNext: true})
		field := func(label, value string) {
			if value != "" {
				details = append(details, pdf.Field{Label: t(label), Value: value})
			}
		}
		given := func(date *string) string {
			if or(date, "") == "" {
				return ""
			}
			return pdfDay(date, locale)
		}
		deadline := given(d.DeadlineDate)
		if deadline != "" && d.DeadlineSource == "handover" {
			deadline = t("defect_pdf_deadline_from_handover", i18n.Args{"date": deadline})
		}
		field("defect_pdf_col_status", status(d.Status))
		field("defect_pdf_severity", t("defect_pdf_severity_"+d.Severity))
		field("defect_pdf_col_location", strings.Join(places, " / "))
		field("defect_pdf_location_detail", or(d.LocationDetail, ""))
		field("defect_pdf_responsible", or(d.ResponsibleContactName, ""))
		field("defect_pdf_col_discovered", pdfDay(&d.DiscoveredOn, locale))
		field("defect_pdf_col_reported", given(d.ReportedOn))
		field("defect_pdf_col_deadline", deadline)
		field("defect_pdf_fixed_on", given(d.FixedOn))
		if js.Trim(d.DescriptionMd) != "" {
			details = append(details, pdf.Text{Text: plainText(d.DescriptionMd), Above: 6})
		}
		if js.Trim(d.ResolutionMd) != "" {
			details = append(details, pdf.Text{Text: t("defect_pdf_resolution"), Bold: true, Above: 6},
				pdf.Text{Text: plainText(d.ResolutionMd)})
		}
		timeline, err := defectTimeline(c, Viewer{}, d.ID)
		if err != nil {
			return doc, err
		}
		history := pdf.Table{Widths: []float64{86, 80, 0}}
		for _, item := range timeline {
			history.Rows = append(history.Rows, []pdf.Cell{
				{{Text: time.UnixMilli(int64(item.At)).In(zone).Format(pdfLayouts[locale].stamp), Color: pdf.Muted}},
				{{Text: or(item.UserName, "–"), Color: pdf.Muted}},
				pdfCell(describeDefectEvent(item, t)),
			})
		}
		details = append(details,
			pdf.Text{Text: t("defect_pdf_history"), Bold: true, Above: 8, Below: 2, KeepWithNext: true}, history)
	}
	if len(defects) == 0 {
		blocks = append(blocks, pdf.Text{Text: t("defect_pdf_empty"), Above: 12})
	} else {
		blocks = append(append(blocks, overview), details...)
	}

	return pdf.Doc{
		Title:      t("defect_pdf_title"),
		Date:       c.Today,
		FooterLeft: t("defect_pdf_generated", i18n.Args{"date": pdfDay(&c.Today, locale)}),
		FooterPage: func(page, pages int) string {
			return t("defect_pdf_page", i18n.Args{"page": page, "pages": pages})
		},
		Blocks: blocks,
	}, nil
}

func describeDefectEvent(item contract.DefectTimelineItem, t func(string, ...i18n.Args) string) string {
	if item.Kind == "comment" {
		if or(item.Deleted, false) {
			return t("defect_pdf_comment") + ": " + t("defect_pdf_comment_deleted")
		}
		return t("defect_pdf_comment") + ": " + plainText(item.BodyMd)
	}
	note := plainText(item.BodyMd)
	switch or(item.Type, "") {
	case "created":
		return t("defect_pdf_event_created")
	case "status":
		status := func(s *string) string {
			if s == nil {
				return "–"
			}
			return t("defect_pdf_status_" + *s)
		}
		line := t("defect_pdf_event_status", i18n.Args{"from": status(item.FromStatus.V), "to": status(item.ToStatus.V)})
		if note != "" {
			line += ". " + note
		}
		return line
	}
	return t("defect_pdf_event_correspondence") + ": " + note
}

// defectPDF is the list of the defects that fit the query as a PDF in the language given.
func defectPDF(c *app.Ctx, q contract.ExportDefectsQuery, locale string) ([]byte, error) {
	doc, err := defectDocument(c, q, locale)
	if err != nil {
		return nil, err
	}
	return doc.Render()
}
