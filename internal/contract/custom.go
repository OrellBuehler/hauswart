package contract

import (
	"math"
	"net"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/schema"
	"golang.org/x/net/idna"
)

func obj(v any) *schema.Obj {
	if o, ok := v.(*schema.Obj); ok {
		return o
	}
	return schema.NewObj()
}

func text(v any) string {
	s, _ := v.(string)
	return s
}

// given: neither absent nor null.
func given(v any) bool { return v != nil && v != schema.Undefined }

func notEmpty(v any) bool { return len(obj(v).Keys) > 0 }

func changesMoreThanRev(v any) bool {
	return slices.ContainsFunc(obj(v).Keys, func(k string) bool { return k != "rev" })
}

func newPasswordDiffers(v any) bool {
	return obj(v).Get("newPassword") != obj(v).Get("currentPassword")
}

func distinct(v any, _ *schema.Ctx) any {
	list, _ := v.([]any)
	out := make([]any, 0, len(list))
	for _, item := range list {
		if !slices.Contains(out, item) {
			out = append(out, item)
		}
	}
	return out
}

func allDistinct(v any) bool {
	list, _ := v.([]any)
	return len(distinct(v, nil).([]any)) == len(list)
}

func emptyToNull(v any, _ *schema.Ctx) any {
	if v == "" {
		return nil
	}
	return v
}

func isTrue(v any, _ *schema.Ctx) any { return v == "1" || v == "true" }

func toNumber(v any, _ *schema.Ctx) any { return schema.ToNumber(v) }

func externalPair(v any) bool {
	return given(obj(v).Get("externalSource")) == given(obj(v).Get("externalRef"))
}

func notZero(v any) bool { return v != float64(0) }

func numericCondition(v any) bool {
	o := obj(v)
	_, numeric := o.Get("value").(float64)
	return o.Get("op") == "eq" || o.Get("op") == "ne" || numeric
}

func oneLine(v any) bool { return !strings.ContainsAny(text(v), "\r\n") }

func validHostEntry(v any) bool {
	_, ok := NormalizeHostEntry(text(v))
	return ok
}

func movementSign(v any) bool {
	delta, _ := obj(v).Get("delta").(float64)
	switch obj(v).Get("reason") {
	case "correction":
		return true
	case "used":
		return delta < 0
	}
	return delta > 0
}

var dotRE = regexp.MustCompile(`^(0[1-9]|[1-4]\d|5[0-3])(\d{2})$`)

func validDotOrNull(v any) bool { return v == nil || dotRE.MatchString(text(v)) }

func namesOnePerson(v any) bool { return obj(v).Has("userId") != obj(v).Has("participantId") }
func idsOrAsset(v any) bool     { return obj(v).Has("ids") != obj(v).Has("assetId") }

func parseOptionsJSON(v any, c *schema.Ctx) any {
	if schema.Trim(text(v)) == "" {
		return schema.NewObj()
	}
	out, err := schema.ParseJSON([]byte(text(v)))
	if err != nil {
		c.Add("options is not valid JSON")
		return nil
	}
	return out
}

func bookParticipant(v any) bool {
	o := obj(v)
	user, participant, name := o.Has("userId"), o.Has("participantId"), o.Has("name")
	switch {
	case user:
		return !participant && !name
	case participant:
		return true
	}
	return name && o.Get("archived") != true
}

func budgetHasScope(v any) bool {
	return text(obj(v).Get("bookId")) != "" || text(obj(v).Get("category")) != ""
}

func endsAfterStart(v any) bool {
	start, end := text(obj(v).Get("startDate")), text(obj(v).Get("endDate"))
	return start == "" || end == "" || end >= start
}

func exactlyOneFrom(v any) bool {
	return given(obj(v).Get("fromUserId")) != given(obj(v).Get("fromParticipantId"))
}

func exactlyOneTo(v any) bool {
	return given(obj(v).Get("toUserId")) != given(obj(v).Get("toParticipantId"))
}

func atMostOneFrom(v any) bool {
	return !obj(v).Has("fromUserId") || !obj(v).Has("fromParticipantId")
}
func atMostOneTo(v any) bool { return !obj(v).Has("toUserId") || !obj(v).Has("toParticipantId") }

func oneDeadline(v any) bool { return !obj(v).Has("deadlineSource") || !obj(v).Has("deadlineDate") }

func toNotBeforeFrom(v any) bool {
	from, to := obj(v).Get("from"), obj(v).Get("to")
	return from == schema.Undefined || to == schema.Undefined || text(to) >= text(from)
}

func supportedInstant(v any) bool {
	ms, ok := dates.ParseInstant(text(v))
	return ok && dates.IsSupportedInstant(ms)
}

func pageSlugFree(v any) bool { return !slices.Contains(ReservedPageSlugs, text(v)) }

func validPageRange(v any) bool {
	_, _, ok := ParsePageRange(text(v))
	return ok
}

func namesAnEntry(v any) bool {
	costs, _ := obj(v).Get("createdCostIds").([]any)
	fills, _ := obj(v).Get("createdFuelLogIds").([]any)
	return len(costs)+len(fills) > 0
}

func supportedDate(v any) bool { return dates.IsSupported(text(v)) }
func validDate(v any) bool     { return dates.IsValid(text(v)) }

func httpURL(v any) bool { return IsHTTPURL(text(v)) }

// IsHTTPURL accepts an http:// or https:// address with a host and without a user name or password.
func IsHTTPURL(value string) bool {
	u, ok := schema.ParseURL(value)
	return ok && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil
}

var rateRE = regexp.MustCompile(`^\d{1,6}(?:\.\d{1,12})?$`)

// IsExchangeRate accepts a plain decimal with a point, more than zero, with at most 6 digits before and 12 after it.
func IsExchangeRate(s string) bool {
	return rateRE.MatchString(s) && strings.ContainsAny(s, "123456789")
}

func validExchangeRate(v any) bool { return IsExchangeRate(text(v)) }

var pagesRE = regexp.MustCompile(`^([1-9]\d{0,3})(?:-([1-9]\d{0,3}))?$`)

// ParsePageRange reads "3" as page 3 and "3-8" as pages 3 to 8, at most 20 of them.
func ParsePageRange(pages string) (first, last int, ok bool) {
	m := pagesRE.FindStringSubmatch(schema.Trim(pages))
	if m == nil {
		return 0, 0, false
	}
	first, _ = strconv.Atoi(m[1])
	last = first
	if m[2] != "" {
		last, _ = strconv.Atoi(m[2])
	}
	return first, last, last >= first && last-first+1 <= AttachmentPreviewMaxPages
}

var hostEntryRE = regexp.MustCompile(`^(\[[0-9a-fA-F:.]+\]|[^\s/\\:@?#\[\]*]+)(?::(\d{1,5}))?$`)

// CanonicalHost writes a host name or address as the URL parser of a browser does: lower case, IDN as punycode, IP
// spellings canonical, no trailing dot.
func CanonicalHost(host string) (string, bool) {
	if strings.HasPrefix(host, "[") {
		addr, err := netip.ParseAddr(strings.Trim(host, "[]"))
		if err != nil || !addr.Is6() {
			return "", false
		}
		return "[" + ipv6(addr) + "]", true
	}
	ascii, err := idna.Lookup.ToASCII(host)
	if err != nil {
		if strings.IndexFunc(host, func(r rune) bool { return r > 0x7f }) >= 0 {
			return "", false
		}
		ascii = strings.ToLower(host)
	}
	if addr, numeric, ok := legacyIPv4(ascii); numeric {
		return addr, ok
	}
	ascii = strings.TrimSuffix(ascii, ".")
	return ascii, ascii != ""
}

func ipv6(addr netip.Addr) string {
	if addr.Is4In6() {
		b := addr.As16()
		hex := func(hi, lo byte) string { return strconv.FormatUint(uint64(hi)<<8|uint64(lo), 16) }
		return "::ffff:" + hex(b[12], b[13]) + ":" + hex(b[14], b[15])
	}
	return addr.WithZone("").String()
}

// legacyIPv4 reads the spellings of an IPv4 address a browser accepts (0x7f.1, 2130706433). `numeric` says the text
// is meant as an address, `ok` that it is one.
func legacyIPv4(host string) (addr string, numeric, ok bool) {
	parts := strings.Split(strings.TrimSuffix(host, "."), ".")
	number := func(s string) (uint64, bool) {
		if s == "" {
			return 0, false
		}
		base := 10
		if len(s) >= 2 && (s[:2] == "0x" || s[:2] == "0X") {
			s, base = s[2:], 16
			if s == "" {
				return 0, true
			}
		} else if len(s) > 1 && s[0] == '0' {
			s, base = s[1:], 8
		}
		n, err := strconv.ParseUint(s, base, 64)
		return n, err == nil
	}
	last := parts[len(parts)-1]
	_, isNumber := number(last)
	allDigits := last != "" && strings.Trim(last, "0123456789") == ""
	if !isNumber && !allDigits {
		return "", false, false
	}
	if len(parts) > 4 {
		return "", true, false
	}
	var value uint64
	for i, part := range parts {
		n, valid := number(part)
		if !valid {
			return "", true, false
		}
		if i < len(parts)-1 {
			if n > 255 {
				return "", true, false
			}
			value |= n << (8 * (3 - i))
		} else {
			if n >= uint64(math.Pow(256, float64(5-len(parts)))) {
				return "", true, false
			}
			value |= n
		}
	}
	return net.IPv4(byte(value>>24), byte(value>>16), byte(value>>8), byte(value)).String(), true, true
}

// NormalizeHostEntry writes an allow-list entry (`host` or `host:port`) in canonical form.
func NormalizeHostEntry(input string) (string, bool) {
	m := hostEntryRE.FindStringSubmatch(schema.Trim(input))
	if m == nil {
		return "", false
	}
	host, ok := CanonicalHost(m[1])
	if !ok {
		return "", false
	}
	if m[2] == "" {
		return host, true
	}
	port, err := strconv.Atoi(m[2])
	if err != nil || port < 1 || port > 65535 {
		return "", false
	}
	return host + ":" + strconv.Itoa(port), true
}

const dateRangeMessage = "Expected a date (YYYY-MM-DD) between " + dates.MinDate + " and " + dates.MaxDate + "."

func checkTriggerDates(v any, c *schema.Ctx) {
	for _, field := range obj(v).Keys {
		switch field {
		case "startDate", "date", "dueDate", "until", "extendedUntil":
			if s, ok := obj(v).M[field].(string); ok && !dates.IsSupported(s) {
				c.Add(dateRangeMessage, field)
			}
		}
	}
}

func checkCalendarTrigger(v any, c *schema.Ctx) {
	o := obj(v)
	monthDay, nth, weekly := o.Has("byMonthDay"), o.Has("nth"), o.Get("freq") == "weekly"
	if monthDay && nth {
		c.Add("byMonthDay and nth are mutually exclusive")
	}
	if weekly {
		if monthDay || nth {
			c.Add("weekly rules only take byWeekday")
		}
	} else if o.Has("byWeekday") && !nth {
		c.Add("byWeekday needs nth for monthly and yearly rules")
	}
	if nth && weekly {
		c.Add("nth is not valid for weekly rules")
	}
}

const (
	maxAppointmentDays = 14
	maxTimedSpan       = maxAppointmentDays*dates.DayMS + dates.HourMS
)

// AppointmentSpanProblem says what is wrong with the span of an appointment: the field to report it on and a message,
// both empty when it is fine. The end must come after the start and the whole must not exceed 14 days (a timed one up
// to an hour more in real time, for the hour 14 calendar days can have more when the clocks go back).
func AppointmentSpanProblem(allDay bool, startsAt, endsAt int64, startDate, endDate string) (field, message string) {
	if allDay {
		if endDate < startDate {
			return "endDate", "The end date must not be before the start date."
		}
		if dates.DiffDays(endDate, startDate)+1 > maxAppointmentDays {
			return "endDate", "An appointment lasts at most 14 days."
		}
		return "", ""
	}
	if endsAt <= startsAt {
		return "endsAt", "The end must be after the start."
	}
	if endsAt-startsAt > maxTimedSpan {
		return "endsAt", "An appointment lasts at most 14 days."
	}
	return "", ""
}

func checkSpan(o *schema.Obj, c *schema.Ctx) {
	var field, message string
	if o.Has("startsAt") && o.Has("endsAt") {
		from, _ := dates.ParseInstant(text(o.Get("startsAt")))
		to, _ := dates.ParseInstant(text(o.Get("endsAt")))
		field, message = AppointmentSpanProblem(false, from, to, "", "")
	} else if from, to := text(o.Get("startDate")), text(o.Get("endDate")); dates.IsValid(from) && dates.IsValid(to) {
		field, message = AppointmentSpanProblem(true, 0, 0, from, to)
	}
	if message != "" {
		c.Add(message, field)
	}
}

func checkCreateAppointment(v any, c *schema.Ctx) {
	o := obj(v)
	allDay := o.Get("allDay") == true
	foreign, message := []string{"startDate", "endDate"}, "Only for an all-day appointment: set allDay to true."
	if allDay {
		foreign, message = []string{"startsAt", "endsAt"}, "Not allowed for an all-day appointment."
	}
	for _, key := range foreign {
		if o.Has(key) {
			c.Add(message, key)
		}
	}
	if allDay && !o.Has("startDate") {
		c.Add("Required for an all-day appointment.", "startDate")
	}
	if !allDay && !o.Has("startsAt") {
		c.Add("Required for a timed appointment.", "startsAt")
	}
	if given(o.Get("occurrenceKey")) && !given(o.Get("taskId")) {
		c.Add("Needs a taskId.", "occurrenceKey")
	}
	checkSpan(o, c)
}

func checkUpdateAppointment(v any, c *schema.Ctx) {
	o := obj(v)
	timed := o.Has("startsAt") || o.Has("endsAt")
	dated := o.Has("startDate") || o.Has("endDate")
	if timed && dated {
		c.Add("Give either startsAt and endsAt or startDate and endDate, not both.", "startDate")
	}
	if o.Get("allDay") == true && timed {
		c.Add("Not allowed for an all-day appointment.", "startsAt")
	}
	if o.Get("allDay") == false && dated {
		c.Add("Not allowed for a timed appointment.", "startDate")
	}
	if given(o.Get("occurrenceKey")) && o.Get("taskId") == nil {
		c.Add("Needs a taskId.", "occurrenceKey")
	}
	checkSpan(o, c)
}

func checkNotificationSettings(v any, c *schema.Ctx) {
	o := obj(v)
	if (o.Get("quietStart") == nil) != (o.Get("quietEnd") == nil) {
		c.Add("Set both ends of the quiet hours or neither.", "quietStart")
	}
	targets, _ := o.Get("targets").([]any)
	seen := map[string]bool{}
	for i, t := range targets {
		key := text(obj(t).Get("channel")) + ":" + text(obj(t).Get("target"))
		if seen[key] {
			c.Add("Listed twice.", "targets", i, "target")
		}
		seen[key] = true
	}
}

func checkStepsSource(v any, c *schema.Ctx) {
	o := obj(v)
	url, attachment := given(o.Get("url")), given(o.Get("attachmentId"))
	if url && attachment {
		c.Add("Give a url or an attachmentId, not both.", "attachmentId")
	}
	if given(o.Get("page")) && !attachment {
		c.Add("A page needs the attachmentId of the file it is in.", "page")
	}
	if !given(o.Get("label")) && !url && !attachment {
		c.Add("Give a label, a url or an attachmentId; send null to remove the source.")
	}
}

func checkTaskSteps(v any, c *schema.Ctx) {
	steps, _ := obj(v).Get("steps").([]any)
	seen := map[string]bool{}
	for i, step := range steps {
		id, ok := obj(step).Get("id").(string)
		if !ok {
			continue
		}
		if seen[id] {
			c.Add("The same step is listed twice.", "steps", i, "id")
		}
		seen[id] = true
	}
}

// The smallest floor a scan may bring: a tenth of a square metre.
const minFloorArea = 100_000

func floorHasArea(v any) bool {
	corners, _ := v.([]any)
	twice := 0.0
	coordinate := func(i int, key string) float64 {
		n, _ := obj(corners[i%len(corners)]).Get(key).(float64)
		return n
	}
	for i := range corners {
		twice += coordinate(i, "x")*coordinate(i+1, "y") - coordinate(i+1, "x")*coordinate(i, "y")
	}
	return math.Abs(twice)/2 >= minFloorArea
}

func assetIDOrNew(v any) bool { return obj(v).Has("assetId") != obj(v).Has("newAsset") }
func roomIDOrNew(v any) bool  { return !obj(v).Has("roomId") || !obj(v).Has("newRoom") }
func planIDOrName(v any) bool { return obj(v).Has("planId") != obj(v).Has("name") }

func onceEach(list any, key string, seen map[any]bool) bool {
	items, _ := list.([]any)
	for _, item := range items {
		if id := obj(item).Get(key); given(id) {
			if seen[id] {
				return false
			}
			seen[id] = true
		}
	}
	return true
}

func roomsOnce(v any) bool { return onceEach(obj(v).Get("rooms"), "roomId", map[any]bool{}) }

func assetsOnce(v any) bool {
	rooms, _ := obj(v).Get("rooms").([]any)
	seen := map[any]bool{}
	for _, room := range rooms {
		if !onceEach(obj(room).Get("assets"), "assetId", seen) {
			return false
		}
	}
	return true
}
