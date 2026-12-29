package engine

import (
	"cmp"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/js"
)

// CounterReset says whether a counter dropped by at least minDrop.
func CounterReset(before, after, minDrop float64) bool {
	return finite(&before) && finite(&after) && after < before && before-after >= minDrop
}

func byTime(samples []Sample) []Sample {
	sorted := slices.Clone(samples)
	slices.SortStableFunc(sorted, func(a, b Sample) int { return cmp.Compare(a.At, b.At) })
	return sorted
}

func sinceLastReset(samples []Sample) []Sample {
	sorted := byTime(samples)
	start := 0
	for i := 1; i < len(sorted); i++ {
		if sorted[i].Value < sorted[i-1].Value {
			start = i
		}
	}
	return sorted[start:]
}

func (in *Input) counterDelta() Due {
	t := in.Trigger
	last := latestByInstant(in.Completions)
	key := "c:init"
	if last != nil {
		key = "c:" + last.ID
	}
	// The date the time half of `orEvery` falls on, "" without one.
	limit := ""
	if t.OrEvery != nil {
		base := in.StartedOn
		if last != nil {
			base = last.CompletedDate
		}
		limit = AddInterval(base, t.OrEvery.Every, t.OrEvery.Unit)
	}
	// Without a usable counter the counter half says nothing; the time half still does.
	withoutCounter := func(reason string) Due {
		if limit == "" {
			return undated("unknown", key, reason)
		}
		return in.dated(limit, "exact", key, reason)
	}

	signal, missing := in.lookup(*t.EntityID, true)
	if signal == nil {
		return withoutCounter(missing)
	}
	value := *signal.Numeric
	baseline := in.State.CounterBaseline
	if with := latestByInstant(slices.DeleteFunc(slices.Clone(in.Completions), func(c Completion) bool {
		return !finite(c.CounterValue)
	})); with != nil {
		baseline = with.CounterValue
	}
	if baseline == nil {
		return withoutCounter("baseline_missing")
	}

	reasons := []string{}
	from := *baseline
	delta := value - from
	if delta < 0 {
		delta, from = value, 0
		reasons = append(reasons, "counter_reset")
	}
	progress := &Progress{Current: delta, Target: *t.Threshold, Unit: t.Unit}
	atLimit := func() Due {
		due := in.dated(limit, "exact", key, reasons...)
		due.Progress = progress
		return due
	}

	if delta >= *t.Threshold {
		since := in.Now
		if in.State.DueSince != nil {
			since = *in.State.DueSince
		}
		date := dates.LocalDate(in.TZ, since)
		// The time limit passed before the counter got there: it set the date.
		if limit != "" && limit < date {
			return atLimit()
		}
		return Due{Status: in.dueStatus(date), DueDate: &date, DueKind: "condition", OccurrenceKey: key, Progress: progress,
			Reasons: reasons}
	}

	windows := estimateWindows
	if signal.Source == ManualSource {
		windows = sparseWindows
	}
	estimate := estimateCrossing(sinceLastReset(in.Samples[*t.EntityID]), from+*t.Threshold, true, &value, in.Today, in.TZ, windows)
	fromHistory := false
	if estimate == nil {
		if estimate = estimateFromCompletions(in.Completions); estimate != nil {
			estimate.Date = max(estimate.Date, dates.AddDays(in.Today, 1))
			fromHistory = true
		}
	}

	// The earlier of the two dates is the one shown (ShownDate). The time limit is certain, the estimate only a guess, so
	// the guess is shown only when the counter is expected to get there first; the limit stays the due date either way,
	// because it is a hard one: the status, the "due soon" notification and the calendar feed are about it.
	if limit != "" && (estimate == nil || estimate.Date >= limit) {
		return atLimit()
	}
	if estimate == nil {
		due := undated("ok", key, reasons...)
		due.Progress = progress
		return due
	}
	if fromHistory {
		reasons = append(reasons, "estimate_from_history")
	}
	due := Due{Status: "ok", DueKind: "estimated", OccurrenceKey: key, Progress: progress, Estimate: estimate, Reasons: reasons}
	if limit != "" {
		due.Status, due.DueDate = in.statusFor(limit), &limit
	}
	return due
}

// dueStatus is due, or overdue once the grace days are over.
func (in *Input) dueStatus(date string) string {
	if in.Today > dates.AddDays(date, int(in.GraceDays)) {
		return "overdue"
	}
	return "due"
}

const (
	minSpanDays          = 7
	maxHorizonDays       = 365
	mediumConfidenceSpan = 14
)

var (
	estimateWindows = []int{28, 90}
	// sparseWindows is for readings someone types in now and then (an odometer): a year back when nothing nearer is enough.
	sparseWindows = []int{28, 90, 365}
)

func slopePerDay(samples []Sample) float64 {
	t0, n := samples[0].At, float64(len(samples))
	var sumX, sumY float64
	xs := make([]float64, len(samples))
	for i, s := range samples {
		xs[i] = float64(s.At-t0) / dates.DayMS
		sumX += xs[i]
		sumY += s.Value
	}
	meanX, meanY := sumX/n, sumY/n
	var num, den float64
	for i, s := range samples {
		num += (xs[i] - meanX) * (s.Value - meanY)
		den += (xs[i] - meanX) * (xs[i] - meanX)
	}
	return num / den
}

// trend is how much a reading rises a day (negative when it falls), measured over the first window with enough samples.
type trend struct {
	perDay float64
	newest Sample
	span   float64
}

func trendOf(samples []Sample, today, tz string, windows []int) (trend, bool) {
	todayN := dates.DayNumber(today)
	var dated []Sample
	var days []int
	for _, s := range byTime(samples) {
		if day := dates.DayNumber(dates.LocalDate(tz, s.At)); finite(&s.Value) && day <= todayN {
			dated, days = append(dated, s), append(days, day)
		}
	}
	for _, window := range windows {
		first, _ := slices.BinarySearch(days, todayN-window)
		used := dated[first:]
		if len(used) < 2 {
			continue
		}
		newest := used[len(used)-1]
		if span := float64(newest.At-used[0].At) / dates.DayMS; span >= minSpanDays {
			return trend{slopePerDay(used), newest, span}, true
		}
	}
	return trend{}, false
}

func estimateCrossing(samples []Sample, target float64, up bool, current *float64, today, tz string, windows []int) *Estimate {
	t, ok := trendOf(samples, today, tz, windows)
	if !ok {
		return nil
	}
	rate := t.perDay
	if !up {
		rate = -rate
	}
	if !(rate > 1e-9) {
		return nil
	}
	now := t.newest.Value
	if current != nil {
		now = *current
	}
	remaining := now - target
	if up {
		remaining = -remaining
	}
	if !(remaining > 0) {
		return nil
	}
	n := min(maxHorizonDays, max(1, math.Ceil(js.Fixed(remaining/rate, 9))))
	// The days are counted from the newest sample, which `remaining` is measured at. Counted from today, readings
	// someone types in now and then would push the date back by a day every day. A date that has passed without the
	// target being reached is a wrong guess: the best that can be said is "tomorrow", and not with confidence.
	date := dates.AddDays(dates.LocalDate(tz, t.newest.At), int(n))
	if date <= today {
		return &Estimate{Date: dates.AddDays(today, 1), Confidence: "low"}
	}
	confidence := "medium"
	if t.span < mediumConfidenceSpan {
		confidence = "low"
	}
	return &Estimate{Date: date, Confidence: confidence}
}

func estimateFromCompletions(completions []Completion) *Estimate {
	var done []string
	for _, c := range completions {
		if c.Kind == "done" {
			done = append(done, c.CompletedDate)
		}
	}
	slices.Sort(done)
	done = done[max(0, len(done)-3):]
	if len(done) < 2 {
		return nil
	}
	mean := float64(dates.DiffDays(done[len(done)-1], done[0])) / float64(len(done)-1)
	return &Estimate{Date: dates.AddDays(done[len(done)-1], int(max(1, js.Round(mean)))), Confidence: "low"}
}

func compare(op string, a, b float64) bool {
	switch op {
	case "eq":
		return a == b
	case "ne":
		return a != b
	case "gt":
		return a > b
	case "gte":
		return a >= b
	case "lt":
		return a < b
	}
	return a <= b
}

func (s Signal) number() (float64, bool) {
	if finite(s.Numeric) {
		return *s.Numeric, true
	}
	if s.Text != nil && js.Trim(*s.Text) != "" {
		n, ok := js.Number(*s.Text)
		return n, ok && finite(&n)
	}
	return 0, false
}

// Holds says whether the reading meets the condition; value is a string or a number. Unavailable: the source has no state.
func (s Signal) Holds(op string, value any) (holds, unavailable bool) {
	text := ""
	if s.Text != nil {
		text = strings.ToLower(js.Trim(*s.Text))
	}
	if text == "unavailable" || text == "unknown" {
		return false, true
	}
	wanted, isText := value.(string)
	if isText && (op == "eq" || op == "ne") {
		if text == "" {
			if s.Numeric == nil {
				return false, false
			}
			text = js.String(*s.Numeric)
		}
		return (text == strings.ToLower(js.Trim(wanted))) == (op == "eq"), false
	}
	expected, ok := value.(float64)
	if isText {
		expected, ok = js.Number(wanted)
	}
	actual, has := s.number()
	if !has || !ok || !finite(&expected) {
		return false, false
	}
	return compare(op, actual, expected), false
}

func (in *Input) stateCondition() Due {
	t := in.Trigger
	const idle = "s:none"
	signal, missing := in.lookup(*t.EntityID, false)
	if signal == nil {
		return undated("unknown", idle, missing)
	}
	reasons := []string{}
	active, unavailable := signal.Holds(*t.Op, t.Value)
	if unavailable {
		reasons = append(reasons, "signal_unavailable")
	}
	since := signal.ChangedAt
	if in.State.ActiveSince != nil {
		since = *in.State.ActiveSince
	}
	if active && t.ForMinutes != nil && since+*t.ForMinutes*60_000 > in.Now && *t.ForMinutes > 0 {
		active = false
		reasons = append(reasons, "condition_pending")
	}
	if active {
		key := "s:" + strconv.FormatInt(since, 10)
		if slices.ContainsFunc(in.Completions, func(c Completion) bool { return c.CompletedAt >= since }) {
			return undated("ok", key, "acknowledged")
		}
		date := dates.LocalDate(in.TZ, since)
		return Due{Status: in.dueStatus(date), DueDate: &date, DueKind: "condition", OccurrenceKey: key,
			Reasons: append(reasons, "condition_active")}
	}
	if from := t.EstimateFrom; from != nil {
		if e := estimateCrossing(in.Samples[from.EntityID], from.Target, from.Direction == "up", nil, in.Today, in.TZ, estimateWindows); e != nil {
			return Due{Status: "ok", DueKind: "estimated", OccurrenceKey: idle, Estimate: e, Reasons: reasons}
		}
	}
	return undated("ok", idle, reasons...)
}
