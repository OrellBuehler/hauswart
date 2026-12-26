package core

import (
	"regexp"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/js"
)

// An event carries the name of its item so that it can be found again. A calendar with a field of its own for it may
// keep it there; what counts is that the provider hands it back as RemoteEvent.Ref. An event without it is not ours and
// is never touched.
var markerLine = regexp.MustCompile(`^hw-ref: ([A-Za-z0-9:._-]{1,300})@sync\.hauswart$`)

// MarkerLine is the line that names an event as the one of ref.
func MarkerLine(ref string) string { return "hw-ref: " + ref + "@sync.hauswart" }

// ParseMarker is the ref a description names, "" when it names none; the last marker line counts.
func ParseMarker(description string) string {
	lines := strings.Split(description, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if match := markerLine.FindStringSubmatch(js.Trim(lines[i])); match != nil {
			return match[1]
		}
	}
	return ""
}

var refPrefixes = []struct{ prefix, kind string }{
	{"appointment-", contract.CalendarItemKindAppointments},
	{"task-", contract.CalendarItemKindTaskDue},
	{"prep-", contract.CalendarItemKindPreparations},
	{"defect-", contract.CalendarItemKindDefectDeadlines},
	{"insurance-", contract.CalendarItemKindInsuranceDeadlines},
	{"warranty-", contract.CalendarItemKindWarrantyEnds},
}

// kindOfRef is the kind of item a ref names, "" for a ref this version does not know (it is left alone).
func kindOfRef(ref string) string {
	for _, p := range refPrefixes {
		if strings.HasPrefix(ref, p.prefix) {
			return p.kind
		}
	}
	return ""
}
