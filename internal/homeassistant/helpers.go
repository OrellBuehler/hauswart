package homeassistant

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/netguard"
)

var numberRe = regexp.MustCompile(`^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$`)

// unavailable says whether a state is one Home Assistant uses when a value is not there.
func unavailable(state string) bool {
	switch strings.ToLower(js.Trim(state)) {
	case "unavailable", "unknown", "none", "":
		return true
	}
	return false
}

// numericState is the number of an entity state, nil for anything that is not a plain decimal number.
func numericState(state string) *float64 {
	text := js.Trim(state)
	if unavailable(text) || !numberRe.MatchString(text) {
		return nil
	}
	n, err := strconv.ParseFloat(text, 64)
	if err != nil || math.IsInf(n, 0) {
		return nil
	}
	return &n
}

// The limits of a summary filter.
const (
	maxSummaryMatch = 100
	maxSummaryText  = 200
	maxRepetitions  = 3
	maxGroupDepth   = 3
	maxAllDaySpan   = 366
)

const special = `\^$.|?*+()[]{}`

// The white space of JavaScript, which \s of a pattern stands for.
const spaces = `\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`

// safePattern checks a regular expression against a small subset and gives it as this language writes it. Allowed:
// literals, ., classes with ranges, \d \w \s \b (and upper-case negations), escaped punctuation, ^ $, alternation,
// plain and non-capturing groups, and ? * + on a single atom. Not allowed: {n,m}, lazy or stacked quantifiers,
// quantified groups, lookarounds, backreferences, more than three * or + in all.
func safePattern(source []rune) (string, error) {
	i, unbounded := 0, 0
	var out strings.Builder
	fail := func(why string) error { return inputError("pattern is not allowed: " + why) }
	at := func(n int) rune {
		if n < len(source) {
			return source[n]
		}
		return -1
	}
	isQuantifier := func(r rune) bool { return r == '?' || r == '*' || r == '+' || r == '{' }
	take := func(n int) {
		out.WriteString(string(source[i : i+n]))
		i += n
	}

	quantifier := func() error {
		switch q := at(i); q {
		case '?', '*', '+':
			if q != '?' {
				if unbounded++; unbounded > maxRepetitions {
					return fail("too many repetitions")
				}
			}
			take(1)
			if isQuantifier(at(i)) {
				return fail("stacked quantifier")
			}
		case '{':
			return fail("{n,m} repetition")
		}
		return nil
	}
	escape := func(inClass bool) error {
		c := at(i + 1)
		switch {
		case c == -1:
			return fail("dangling backslash")
		case c == 's':
			if inClass {
				out.WriteString(spaces)
			} else {
				out.WriteString("[" + spaces + "]")
			}
			i += 2
		case c == 'S' && !inClass:
			out.WriteString("[^" + spaces + "]")
			i += 2
		case strings.ContainsRune("dwDWSb", c) && !(inClass && c == 'b'), strings.ContainsRune(special+"-/", c):
			take(2)
		default:
			return fail("unsupported escape")
		}
		return nil
	}
	charClass := func() error {
		take(1) // [
		if at(i) == '^' {
			take(1)
		}
		for count := 0; ; count++ {
			switch at(i) {
			case -1:
				return fail("unterminated class")
			case ']':
				if count == 0 {
					return fail("empty class")
				}
				take(1)
				return nil
			case '[':
				return fail("nested class")
			case '\\':
				if err := escape(true); err != nil {
					return err
				}
			default:
				take(1)
			}
			if at(i) == '-' && at(i+1) != ']' && at(i+1) != -1 {
				take(1)
				switch at(i) {
				case '\\':
					if err := escape(true); err != nil {
						return err
					}
				case '[':
					return fail("nested class")
				default:
					take(1)
				}
			}
		}
	}
	var alternation func(depth int) error
	alternation = func(depth int) error {
		if depth > maxGroupDepth {
			return fail("groups nested too deeply")
		}
		for {
			var err error
			switch c := at(i); {
			case c == -1 || c == ')':
				return nil
			case c == '|':
				take(1)
				continue
			case c == '(':
				take(1)
				if at(i) == '?' {
					if at(i+1) != ':' {
						return fail("lookaround or named group")
					}
					take(2)
				}
				if err := alternation(depth + 1); err != nil {
					return err
				}
				if at(i) != ')' {
					return fail("unterminated group")
				}
				take(1)
				if isQuantifier(at(i)) {
					return fail("quantified group")
				}
				continue
			case c == '^' || c == '$' || c == '\\' && at(i+1) == 'b':
				if c == '\\' {
					take(2)
				} else {
					take(1)
				}
				if isQuantifier(at(i)) {
					return fail("quantified anchor")
				}
				continue
			case c == '[':
				err = charClass()
			case c == '\\':
				err = escape(false)
			case c == '.':
				take(1)
			case c == ']' || c == '}' || c == '{':
				return fail("stray bracket")
			case strings.ContainsRune(special, c):
				return fail("misplaced character")
			default:
				take(1)
			}
			if err != nil {
				return err
			}
			if err := quantifier(); err != nil {
				return err
			}
		}
	}

	if err := alternation(0); err != nil {
		return "", err
	}
	if i < len(source) {
		return "", fail("unbalanced parenthesis")
	}
	return out.String(), nil
}

var delimited = regexp.MustCompile(`^/(.+)/i?$`)

// summaryMatcher compiles a filter of summaries: a plain substring without regard to case, or /pattern/ in the subset of
// safePattern, of which only the start of a summary is examined. The empty filter lets everything through.
func summaryMatcher(match string) (func(summary string) bool, error) {
	raw := js.Trim(match)
	if raw == "" {
		return func(string) bool { return true }, nil
	}
	if js.Len(raw) > maxSummaryMatch+3 {
		return nil, inputError("pattern is empty or too long")
	}
	if found := delimited.FindStringSubmatch(raw); found != nil {
		if js.Len(found[1]) > maxSummaryMatch {
			return nil, inputError("pattern is empty or too long")
		}
		source, err := safePattern([]rune(found[1]))
		if err != nil {
			return nil, err
		}
		re, err := regexp.Compile("(?i)" + source)
		if err != nil {
			return nil, inputError("pattern is invalid")
		}
		return func(summary string) bool { return re.MatchString(js.Cut(summary, maxSummaryText)) }, nil
	}
	needle := strings.ToLower(raw)
	return func(summary string) bool { return strings.Contains(strings.ToLower(summary), needle) }, nil
}

var offsetRe = regexp.MustCompile(`(?i)(?:Z|[+-]\d{2}:?\d{2})$`)

func timedDate(dateTime, zone string) (string, error) {
	if offsetRe.MatchString(dateTime) {
		if ms, ok := parseDateTime(dateTime); ok {
			return dates.LocalDate(zone, ms), nil
		}
		return "", inputError("event time is not valid")
	}
	// No offset: Home Assistant already sent local wall-clock time.
	if head := js.Cut(dateTime, 10); dates.IsValid(head) {
		return head, nil
	}
	return "", inputError("event time is not valid")
}

// eventDates are the dates in the zone that events fall on, sorted and each once. An all-day event covers every day up to
// its exclusive end, at most a year; a timed one counts on the date it starts.
func eventDates(events []haEvent, zone, summaryMatch string) ([]string, error) {
	matches, err := summaryMatcher(summaryMatch)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, e := range events {
		if !matches(e.Summary) {
			continue
		}
		first := e.Start.Date
		if first == "" {
			day, err := timedDate(e.Start.DateTime, zone)
			if err != nil {
				return nil, err
			}
			out = append(out, day)
			continue
		}
		end := dates.AddDays(first, 1)
		if e.End != nil && e.End.Date != "" {
			end = e.End.Date
		}
		day := first
		for n := 0; n < maxAllDaySpan && day < end; n++ {
			out = append(out, day)
			day = dates.AddDays(day, 1)
		}
		if first >= end {
			out = append(out, first)
		}
	}
	slices.Sort(out)
	return slices.Compact(out), nil
}

// The limits of a push notification.
const (
	maxActions     = 3
	maxTitle       = 100
	maxMessage     = 600
	maxActionTitle = 40
)

var (
	tagRe    = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`)
	actionRe = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,100}$`)
	levels   = []string{"passive", "active", "time-sensitive", "critical"}
)

type pushAction struct {
	Action string `json:"action"`
	Title  string `json:"title"`
}

type notificationInput struct {
	Title   string `json:"title"`
	Message string `json:"message"`
	// URL is opened when the notification is tapped: an absolute http(s) URL or a path.
	URL string `json:"url"`
	// Tag replaces an earlier notification with the same one.
	Tag     string       `json:"tag"`
	Actions []pushAction `json:"actions"`
	// InterruptionLevel is for iOS only.
	InterruptionLevel *string `json:"interruptionLevel"`
}

type pushData struct {
	URL         string            `json:"url"`
	ClickAction string            `json:"clickAction"`
	Tag         string            `json:"tag"`
	Actions     []pushAction      `json:"actions,omitzero"`
	Push        map[string]string `json:"push,omitzero"`
}

type pushPayload struct {
	Title   string   `json:"title"`
	Message string   `json:"message"`
	Data    pushData `json:"data"`
}

func clip(text string, limit int) string {
	t := js.Trim(text)
	if js.Len(t) <= limit {
		return t
	}
	return js.Cut(t, limit-1) + "…"
}

// checkTarget: an absolute http(s) URL or a path, without white space or control characters.
func checkTarget(target string) error {
	odd := func(r rune) bool { return r < 0x20 || r == 0x7f || js.Trim(string(r)) == "" }
	ok := target != "" && js.Len(target) <= 2000 && !strings.ContainsFunc(target, odd)
	if ok && (!strings.HasPrefix(target, "/") || strings.HasPrefix(target, "//")) {
		parsed, valid := netguard.ParseURL(target)
		ok = valid && (parsed.Scheme == "http" || parsed.Scheme == "https")
	}
	if !ok {
		return inputError("notification url is not valid")
	}
	return nil
}

// actionableNotification is the service data for notify.mobile_app_<device> (the iOS and Android companion apps):
// data.url for iOS and data.clickAction for Android open the same target, data.tag replaces an earlier notification,
// data.actions are the buttons (at most three, the Android limit). The texts are shortened to fit a push.
func actionableNotification(in notificationInput) (out pushPayload, err error) {
	if js.Trim(in.Message) == "" {
		return out, inputError("notification message is empty")
	}
	if err := checkTarget(in.URL); err != nil {
		return out, err
	}
	if !tagRe.MatchString(in.Tag) {
		return out, inputError("notification tag is not valid")
	}
	if len(in.Actions) > maxActions {
		return out, inputError("at most 3 actions are supported")
	}
	seen := map[string]bool{}
	var actions []pushAction
	for _, a := range in.Actions {
		if !actionRe.MatchString(a.Action) || js.Trim(a.Title) == "" {
			return out, inputError("notification action is not valid")
		}
		if seen[a.Action] {
			return out, inputError("duplicate notification action")
		}
		seen[a.Action] = true
		actions = append(actions, pushAction{a.Action, clip(a.Title, maxActionTitle)})
	}
	out = pushPayload{Title: clip(in.Title, maxTitle), Message: clip(in.Message, maxMessage),
		Data: pushData{URL: in.URL, ClickAction: in.URL, Tag: in.Tag, Actions: actions}}
	if level := in.InterruptionLevel; level != nil {
		if !slices.Contains(levels, *level) {
			return pushPayload{}, inputError("interruption level is not valid")
		}
		out.Data.Push = map[string]string{"interruption-level": *level}
	}
	return out, nil
}
