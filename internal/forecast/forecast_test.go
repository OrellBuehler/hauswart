package forecast

import (
	"maps"
	"reflect"
	"slices"
	"testing"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
)

func paid(amount int64, days ...string) (out []Booked) {
	for _, d := range days {
		out = append(out, Booked{EntryID: d, Date: d, AmountMinor: amount})
	}
	return out
}

func TestFindRhythm(t *testing.T) {
	const today = "2027-01-15"
	type want struct {
		months          int
		amount, basedOn int64
		last            string
	}
	for name, test := range map[string]struct {
		booked []Booked
		want   *want
	}{
		"quarterly, not always on the same day": {paid(120000, "2026-04-03", "2026-07-01", "2026-10-08", "2026-12-30"), &want{3, 120000, 4, "2026-12-30"}},
		"monthly":                               {paid(9900, "2026-10-01", "2026-11-02", "2026-12-01", "2027-01-04"), &want{1, 9900, 4, "2027-01-04"}},
		"twice a year needs three":              {paid(9900, "2026-07-01", "2027-01-04"), nil},
		"once a year needs two":                 {paid(33500, "2026-01-20", "2025-01-24"), &want{12, 33500, 1, "2026-01-20"}},
		"two a year apart, quite different":     {append(paid(33500, "2025-01-24"), paid(60000, "2026-01-20")...), nil},
		"once":                                  {paid(33500, "2026-01-20"), nil},
		"nothing":                               {nil, nil},
		"a year apart and three months late":    {paid(33500, "2024-10-01", "2025-10-01"), nil},
		"over":                                  {paid(9900, "2026-05-01", "2026-06-01", "2026-07-01"), nil},
		"no rhythm":                             {paid(9900, "2026-05-01", "2026-06-10", "2026-10-01", "2027-01-01"), nil},
		"the average of the last year when it changes": {
			append(append(paid(10000, "2026-01-10", "2026-04-10"), paid(11000, "2026-07-10")...), paid(12000, "2026-10-10")...),
			&want{3, 10750, 4, "2026-10-10"},
		},
		"the last amount once it stays": {
			append(paid(10000, "2026-01-10", "2026-04-10"), paid(12000, "2026-07-10", "2026-10-10")...),
			&want{3, 12000, 4, "2026-10-10"},
		},
		"a final bill in between": {
			append(paid(10000, "2026-04-10", "2026-07-10", "2026-10-10"), paid(43000, "2026-08-20")...),
			&want{3, 10000, 3, "2026-10-10"},
		},
		"two people's shares are one payment": {
			paid(40000, "2026-03-01", "2026-03-03", "2026-06-01", "2026-06-01", "2026-09-02", "2026-09-01", "2026-12-01", "2026-12-04"),
			&want{3, 80000, 4, "2026-12-01"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			got := FindRhythm(test.booked, today)
			switch {
			case test.want == nil && got != nil:
				t.Errorf("got %+v, want none", *got)
			case test.want != nil && got == nil:
				t.Error("got none")
			case got != nil:
				if w := (want{got.Months, got.AmountMinor, got.BasedOn, got.Last.Date}); w != *test.want {
					t.Errorf("got %+v, want %+v", w, *test.want)
				}
			}
		})
	}
}

func TestDates(t *testing.T) {
	const from, to = "2027-01-15", "2028-01-14"
	for name, test := range map[string]struct {
		anchor string
		months int
		paid   bool
		want   []string
	}{
		"after a payment":          {"2026-12-30", 3, true, []string{"2027-03-30", "2027-06-30", "2027-09-30", "2027-12-30"}},
		"overdue, expected now":    {"2026-10-10", 3, true, []string{"2027-01-15", "2027-04-10", "2027-07-10", "2027-10-10", "2028-01-10"}},
		"yearly is there once":     {"2020-01-15", 12, false, []string{"2027-01-15"}},
		"yearly, the day before":   {"2020-01-14", 12, false, []string{"2028-01-14"}},
		"end of the month":         {"2026-08-31", 6, false, []string{"2027-02-28", "2027-08-31"}},
		"starts within the window": {"2027-11-01", 1, false, []string{"2027-11-01", "2027-12-01", "2028-01-01"}},
		"paid ahead":               {"2027-02-01", 12, true, nil},
	} {
		t.Run(name, func(t *testing.T) {
			if got := Dates(test.anchor, test.months, test.paid, from, to); !slices.Equal(got, test.want) {
				t.Errorf("got %v, want %v", got, test.want)
			}
		})
	}
}

func TestPayeeKey(t *testing.T) {
	for _, same := range [][2]string{
		{"Akonto Q3 2026", "akonto q4 2026"}, {"Stockwerk Muster, Januar 27", "Stockwerk Muster April 2027"}, {"Muster AG", "MUSTER AG "},
	} {
		if a, b := PayeeKey(same[0]), PayeeKey(same[1]); a != b || a == "" {
			t.Errorf("%q and %q: %q, %q", same[0], same[1], a, b)
		}
	}
	if PayeeKey("2026-07") != "" {
		t.Error("a date says nothing")
	}
}

func TestUsualLife(t *testing.T) {
	for name, want := range map[string]int64{
		"Kühlschrank": 10, "Einbaukühlschrank Küche": 10, "Waschmaschine": 15, "Tumbler mit Wärmepumpe": 15, "Wärmepumpe": 20, "Wärmepumpentumbler": 15,
		"Dishwasher": 15, "Smoke detector hallway": 10, "Rauchmelder Gang": 10, "Combi-Steamer": 10, "Steckdose Waschmaschine": 0, "Sofa": 0,
		"Temperatursensor Kühlschrank": 0, "Kochfeld Induktion": 15, "Boiler": 20,
	} {
		if got := UsualLife(name, ""); got != want {
			t.Errorf("%s: %d years, want %d", name, got, want)
		}
	}
	if UsualLife("Muster X200", "Geschirrspüler") != 15 {
		t.Error("the category counts too")
	}
}

func line(source, area, words string, total int64, assets ...string) Line {
	return Line{Source: source, Area: area, Words: Words(words), Payees: Words(words), AssetIDs: assets, Currency: "CHF", TotalMinor: total}
}

func TestDuplicates(t *testing.T) {
	const (
		recurring, insurance, task, history = contract.CostForecastSourceRecurring, contract.CostForecastSourceInsurance,
			contract.CostForecastSourceTask, contract.CostForecastSourceHistory
		replacement = contract.CostForecastSourceReplacement
		ins, reg    = contract.CostForecastAreaInsurance, contract.CostForecastAreaRegular
		maint, repl = contract.CostForecastAreaMaintenance, contract.CostForecastAreaReplacement
	)
	once := func(l Line) Line { l.Once = true; return l }
	apart := func(l Line) Line { l.Apart = true; return l }
	euro := func(l Line) Line { l.Currency = "EUR"; return l }
	for name, test := range map[string]struct {
		lines []Line
		want  map[int]int
	}{
		"a policy with its recurring cost": {
			[]Line{line(recurring, ins, "Hausratversicherung", 48000), line(insurance, ins, "Hausrat Muster Versicherung", 45000)},
			map[int]int{1: 0},
		},
		"the same amount for another policy without a common word": {
			[]Line{line(recurring, ins, "Beispiel Police", 48000), line(insurance, ins, "Hausrat", 48000)},
			map[int]int{1: 0},
		},
		"another amount without a common word": {
			[]Line{line(recurring, ins, "Beispiel Police", 48000), line(insurance, ins, "Hausrat", 46000)},
			map[int]int{},
		},
		"the car's insurance": {
			[]Line{line(recurring, ins, "Vollkasko", 90000, "car"), line(insurance, ins, "Motorfahrzeug", 93000, "car")},
			map[int]int{1: 0},
		},
		"three times the same payment": {
			[]Line{line(history, ins, "Muster Versicherung Hausrat", 48000), line(insurance, ins, "Hausrat", 48000), line(recurring, ins, "Hausrat", 48000)},
			map[int]int{1: 2, 0: 2},
		},
		"past payments and a task to pay": {
			[]Line{line(task, reg, "Serafe bezahlen", 33500), line(history, reg, "Serafe AG", 33500)},
			map[int]int{1: 0},
		},
		"like names, different amounts": {
			[]Line{line(recurring, reg, "Stockwerk Akonto", 480000), line(history, reg, "Stockwerk Erneuerungsfonds", 120000)},
			map[int]int{},
		},
		"two policies, the nearer amount wins": {
			[]Line{line(recurring, ins, "Muster", 50000), line(insurance, ins, "Muster Hausrat", 44000), line(insurance, ins, "Muster Haftpflicht", 50100)},
			map[int]int{2: 0},
		},
		"several policies on one bill": {
			[]Line{line(insurance, ins, "Muster Hausrat", 40000), line(insurance, ins, "Muster Haftpflicht", 15000), line(history, ins, "Muster AG", 55000)},
			map[int]int{2: 0},
		},
		"several policies in one recurring cost": {
			[]Line{line(insurance, ins, "Muster Hausrat", 40000), line(insurance, ins, "Muster Haftpflicht", 15000), line(recurring, ins, "Muster AG", 55000)},
			map[int]int{0: 2, 1: 2},
		},
		"the household says it is another one": {
			[]Line{line(recurring, ins, "Hausrat", 48000), apart(line(insurance, ins, "Hausrat", 48000))},
			map[int]int{},
		},
		"another currency": {
			[]Line{line(recurring, ins, "Hausrat", 48000), euro(line(insurance, ins, "Hausrat", 48000))},
			map[int]int{},
		},
		"a planned replacement": {
			[]Line{once(line(task, maint, "Neuer Geschirrspüler", 150000, "dw")), line(replacement, repl, "Geschirrspüler", 180000, "dw")},
			map[int]int{1: 0},
		},
		"a small job is no replacement": {
			[]Line{once(line(task, maint, "Geschirrspüler entkalken", 2000, "dw")), line(replacement, repl, "Geschirrspüler", 180000, "dw")},
			map[int]int{},
		},
	} {
		t.Run(name, func(t *testing.T) {
			if got := Duplicates(test.lines); !maps.Equal(got, test.want) {
				t.Errorf("got %v, want %v", got, test.want)
			}
		})
	}
}

func TestBillOf(t *testing.T) {
	quarters := line(contract.CostForecastSourceHistory, contract.CostForecastAreaRegular, "Stockwerk Muster", 480000)
	for _, d := range []string{"2027-01-30", "2027-04-30", "2027-07-30"} {
		quarters.Payments = append(quarters.Payments, Payment{d, 120000})
	}
	bill := func(words, due string, amount int64) Line {
		l := line(contract.CostForecastSourceBill, contract.CostForecastAreaBills, words, amount)
		l.Payments = []Payment{{due, amount}}
		return l
	}
	unused := func(int, int) bool { return false }
	for name, test := range map[string]struct {
		bill Line
		want []any
	}{
		"same payee, a little more":    {bill("Stockwerk Muster Q2", "2027-04-20", 125000), []any{0, 1, true}},
		"exactly the amount":           {bill("Verwaltung", "2027-04-20", 120000), []any{0, 1, true}},
		"another payee, a little more": {bill("Verwaltung", "2027-04-20", 125000), []any{0, 0, false}},
		"far from any payment":         {bill("Stockwerk Muster", "2027-06-10", 120000), []any{0, 0, false}},
	} {
		t.Run(name, func(t *testing.T) {
			l, p, ok := BillOf(test.bill, []Line{quarters}, unused)
			if got := []any{l, p, ok}; !reflect.DeepEqual(got, test.want) {
				t.Errorf("got %v, want %v", got, test.want)
			}
		})
	}
	if _, _, ok := BillOf(bill("Stockwerk", "2027-04-20", 120000), []Line{quarters}, func(_, p int) bool { return p == 1 }); ok {
		t.Error("a payment has one bill")
	}
}

func TestDatesEnd(t *testing.T) {
	if got := Dates("2027-01-15", 1, false, "2027-01-15", dates.AddDays(dates.AddMonths("2027-01-15", 12), -1)); len(got) != 12 {
		t.Errorf("a year has twelve months, not %d", len(got))
	}
}
