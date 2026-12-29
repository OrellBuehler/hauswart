package engine

import (
	"slices"
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
)

func noon(date string) int64 { return dates.ZonedInstant(date, "12:00", "Europe/Zurich") }

func did(date string, key string) Completion {
	c := Completion{ID: date, CompletedAt: noon(date), CompletedDate: date, Kind: "done"}
	if key != "" {
		c.OccurrenceKey = &key
	}
	return c
}

func TestProject(t *testing.T) {
	const today, until = "2027-01-15", "2028-01-14"
	s := func(v string) *string { return &v }
	n := func(v int64) *int64 { return &v }
	interval := func(every int64, unit, anchor, start string) Trigger {
		return Trigger{Type: "interval", Every: &every, Unit: &unit, Anchor: &anchor, StartDate: &start}
	}
	threshold := 15000.0
	odometer := func(orEvery *contract.TriggerOrEvery) Trigger {
		return Trigger{Type: "counter_delta", EntityID: s("odometer:a"), Threshold: &threshold, OrEvery: orEvery}
	}
	// 1000 a month, so the threshold takes about fifteen months.
	driven := map[string][]Sample{"odometer:a": {{noon("2026-02-01"), 40000}, {noon("2026-07-31"), 46000}, {noon("2027-01-10"), 51433}}}
	reading := func(v float64) map[string]Signal {
		return map[string]Signal{"odometer:a": {Numeric: &v, Source: ManualSource}}
	}
	baseline := 38000.0

	for name, test := range map[string]struct {
		in   Input
		want []string
	}{
		"counted from the completion": {
			Input{Trigger: interval(6, "month", "completion", "2026-01-01"), Completions: []Completion{did("2026-11-20", "")}},
			[]string{"2027-05-20", "2027-11-20"},
		},
		"late counts once, today, and moves what follows": {
			Input{Trigger: interval(6, "month", "completion", "2026-03-01"), Completions: []Completion{did("2026-03-01", "")}},
			[]string{"2027-01-15", "2027-07-15"},
		},
		"on the schedule, several missed count once": {
			Input{Trigger: interval(3, "month", "schedule", "2026-02-01")},
			[]string{"2027-01-15", "2027-02-01", "2027-05-01", "2027-08-01", "2027-11-01"},
		},
		"on the schedule, done ahead of time": {
			Input{Trigger: interval(3, "month", "schedule", "2026-02-01"), Completions: []Completion{did("2027-01-10", "2027-02-01")}},
			[]string{"2027-05-01", "2027-08-01", "2027-11-01"},
		},
		"snoozed": {
			Input{Trigger: interval(6, "month", "schedule", "2027-01-10"), SnoozedUntil: s("2027-02-20")},
			[]string{"2027-02-20", "2027-07-10", "2028-01-10"},
		},
		"yearly on a date": {
			Input{Trigger: Trigger{Type: "calendar", Freq: s("yearly"), Interval: n(1), StartDate: s("2026-01-01"), ByMonth: []int64{4}, ByMonthDay: n(15)},
				Completions: []Completion{did("2026-04-10", "2026-04-15")}},
			[]string{"2027-04-15"},
		},
		"twice a year, once done already": {
			Input{Trigger: Trigger{Type: "min_per_period", Period: s("year"), Count: n(2)}, Completions: []Completion{did("2027-01-05", "")}},
			[]string{"2027-12-31"},
		},
		"on a date": {
			Input{Trigger: Trigger{Type: "one_off", Date: s("2027-06-01")}},
			[]string{"2027-06-01"},
		},
		"on a date that is over": {
			Input{Trigger: Trigger{Type: "one_off", Date: s("2027-06-01")}, Completions: []Completion{did("2027-01-02", "")}},
			nil,
		},
		"after the forecast": {
			Input{Trigger: Trigger{Type: "one_off", Date: s("2028-01-15")}},
			nil,
		},
		"dates of an outside calendar": {
			Input{Trigger: Trigger{Type: "ha_calendar", EntityID: s("calendar.x"), OffsetDays: n(0)},
				ExternalDates: map[string][]string{"calendar.x#": {"2027-01-20", "2027-02-20", "2028-03-01"}}},
			[]string{"2027-01-20", "2027-02-20"},
		},
		"a counter, by what it does in a day": {
			Input{Trigger: odometer(nil), Signals: reading(51433), Samples: driven, State: State{CounterBaseline: &baseline}},
			[]string{"2027-02-27"},
		},
		"a counter with a time limit that comes first": {
			Input{Trigger: odometer(&contract.TriggerOrEvery{Every: 4, Unit: "month"}), Signals: reading(51433), Samples: driven,
				Completions: []Completion{{ID: "c", Kind: "done", CompletedDate: "2026-12-01", CompletedAt: noon("2026-12-01"), CounterValue: ptrTo(50000.0)}}},
			[]string{"2027-04-01", "2027-08-01", "2027-12-01"},
		},
		"a counter without readings": {
			Input{Trigger: odometer(nil)},
			nil,
		},
	} {
		t.Run(name, func(t *testing.T) {
			test.in.Today, test.in.Now, test.in.TZ = today, noon(today), "Europe/Zurich"
			if got := Project(test.in, until); !slices.Equal(got, test.want) {
				t.Errorf("got %v, want %v", got, test.want)
			}
		})
	}
}

func ptrTo[T any](v T) *T { return &v }

func TestProjectIsBounded(t *testing.T) {
	every, unit, anchor, start := int64(1), "day", "schedule", "2015-01-01"
	in := Input{Trigger: Trigger{Type: "interval", Every: &every, Unit: &unit, Anchor: &anchor, StartDate: &start}, Today: "2027-01-15",
		Now: noon("2027-01-15"), TZ: "Europe/Zurich"}
	got := Project(in, "2028-01-14")
	if len(got) != 365 || got[0] != "2027-01-15" || got[364] != "2028-01-14" {
		t.Errorf("%d days, %v", len(got), got[:3])
	}
}
