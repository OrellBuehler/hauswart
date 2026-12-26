package mcp

import (
	"encoding/json/v2"
	"fmt"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

type triggerDoc struct {
	kind, what string
	// example is compact JSON, as the model is shown it.
	example string
}

// triggerDocs has one entry per trigger type of the engine; a test holds them against the schema.
var triggerDocs = []triggerDoc{
	{"interval", "Repeats every N days/weeks/months/years. anchor: completion = counted from the last completion (descaling every 3 months after it was done), schedule = fixed grid from startDate. Optional seasons[]: {fromMonth,toMonth,every,unit} changes the interval in some months.",
		`{"type":"interval","every":3,"unit":"month","anchor":"completion","startDate":"2026-01-15"}`},
	{"calendar", "Calendar rule. freq weekly|monthly|yearly, interval N. weekly: byWeekday [1=Mon..7=Sun]. monthly/yearly: byMonthDay (1..31, -1 = last day) or byWeekday plus nth (1 = first, -1 = last). yearly: byMonth [1..12]. earlyDays: may be done this many days early.",
		`{"type":"calendar","freq":"monthly","interval":1,"byWeekday":[6],"nth":1,"startDate":"2026-01-01"}`},
	{"min_per_period", "At least `count` times per week|month|quarter|year, any day (watering at least twice a week). Optional remindFromFraction 0..1 of the period.",
		`{"type":"min_per_period","period":"week","count":2}`},
	{"one_off", "Once, on a date.",
		`{"type":"one_off","date":"2026-12-24"}`},
	{"warranty", "Reminder before a warranty ends. Optional extendedUntil and leadDays.",
		`{"type":"warranty","until":"2027-11-20","leadDays":60}`},
	{"counter_delta", `Due when a counter entity grew by ` + "`threshold`" + ` since the last completion (a Home Assistant counter, or a vehicle's odometer: entityId "odometer:<asset id>", fed by record_odometer). Optional orEvery {every, unit day|week|month|year}: due when that much time has passed since the last completion (or since the task was created), whichever comes first - a service every 15000 km or every 12 months; the time part keeps working without a counter reading. Optional autoComplete: [{type: "counter_reset", entityId, minDrop} | {type: "state_change", entityId, to, from?}] completes the task by itself when the counter drops or a state changes (any recurring trigger takes it).`,
		`{"type":"counter_delta","entityId":"sensor.example_runtime","threshold":500,"unit":"h","autoComplete":[{"type":"counter_reset","entityId":"sensor.example_runtime","minDrop":100}]}`},
	{"state_condition", "Due while an entity's state matches (op eq|ne|gt|gte|lt|lte; gt/gte/lt/lte need a number). Optional forMinutes (needs the Home Assistant adapter).",
		`{"type":"state_condition","entityId":"sensor.example_filter_life","op":"lt","value":10}`},
	{"ha_calendar", "Follows events of a Home Assistant calendar (waste collection); offsetDays shifts the date, summaryMatch filters events (needs the Home Assistant adapter).",
		`{"type":"ha_calendar","entityId":"calendar.example_waste","summaryMatch":"paper","offsetDays":-1}`},
	{"kept_bill", "A bill from the finance app; normally created by that integration, not by hand.",
		`{"type":"kept_bill","billId":"bill-1","dueDate":"2026-11-30","status":"open"}`},
}

// triggerHelp is the trigger block of the tool descriptions.
func triggerHelp() string {
	lines := make([]string, len(triggerDocs))
	for i, d := range triggerDocs {
		lines[i] = "- " + d.kind + ": " + d.what + " Example: " + d.example
	}
	return "trigger is a JSON object; \"v\":1 is added for you. Types:\n" + strings.Join(lines, "\n")
}

// triggerArg is a trigger as an argument: loose here, validated with the engine's schema in the handler for clear
// messages.
func triggerArg() kind {
	return loose(field{"type", str()}).desc("When the task is due. JSON object with a `type`; see preview_trigger.")
}

// triggerSchema is what the API takes as a trigger.
func triggerSchema() *schema.S { return contract.OpTasksPreview.Body.Fields[0].S }

// parseTrigger checks a trigger and returns it as the API reads it, its members in the schema's order.
func parseTrigger(raw *schema.Obj) (*schema.Obj, contract.Trigger, error) {
	var trigger contract.Trigger
	name, _ := raw.Get("type").(string)
	i := slices.IndexFunc(triggerDocs, func(d triggerDoc) bool { return d.kind == name })
	if i < 0 {
		kinds := make([]string, len(triggerDocs))
		for i, d := range triggerDocs {
			kinds[i] = d.kind
		}
		return nil, trigger, invalid("trigger.type \"%s\" is unknown. Use one of: %s.", name, strings.Join(kinds, ", "))
	}
	input := schema.NewObj()
	input.Set("v", float64(1))
	for _, k := range raw.Keys {
		input.Set(k, raw.Get(k))
	}
	parsed, issues := triggerSchema().Parse(input)
	if len(issues) > 0 {
		problems := make([]string, len(issues))
		for i, issue := range issues {
			path := "trigger"
			for _, p := range issue.Path {
				path += "." + fmt.Sprint(p)
			}
			problems[i] = path + ": " + issue.Message
		}
		return nil, trigger, invalid("Invalid %s trigger. %s. Example: %s", name, strings.Join(problems, "; "), triggerDocs[i].example)
	}
	out, ok := parsed.(*schema.Obj)
	if !ok {
		return nil, trigger, fmt.Errorf("a trigger that is not an object")
	}
	return out, trigger, schema.Decode(out, &trigger)
}

// orderedTrigger is a stored trigger with its members in the order of its type's schema, which is the order it is shown
// in: the Go type has one order for all types.
func orderedTrigger(t contract.Trigger) (any, error) {
	raw, err := json.Marshal(t)
	if err != nil {
		return nil, err
	}
	v, err := schema.ParseJSON(raw)
	if err != nil {
		return nil, err
	}
	s := triggerSchema()
	ordered, issues := (&schema.S{K: schema.Discriminated, Disc: s.Disc, Options: s.Options}).Parse(v)
	if len(issues) > 0 {
		return v, nil
	}
	return ordered, nil
}

func deref[T any](p *T) (v T) {
	if p != nil {
		return *p
	}
	return v
}

var (
	months   = []string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}
	weekdays = []string{"Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"}
)

func every(n int64, unit string) string {
	if n == 1 {
		return "every " + unit
	}
	return fmt.Sprintf("every %d %ss", n, unit)
}

func pick(numbers []int64, names []string) string {
	out := make([]string, len(numbers))
	for i, n := range numbers {
		if n >= 1 && int(n) <= len(names) {
			out[i] = names[n-1]
		}
	}
	return strings.Join(out, "/")
}

// describeTrigger is one line a person would say: "every 3 months, counted from the last completion".
func describeTrigger(t contract.Trigger) string {
	switch t.Type {
	case "interval":
		anchor := "the schedule"
		if deref(t.Anchor) == "completion" {
			anchor = "the last completion"
		}
		base := every(deref(t.Every), deref(t.Unit)) + ", counted from " + anchor
		if len(t.Seasons) > 0 {
			return base + ", with seasonal changes"
		}
		return base
	case "calendar":
		unit := map[string]string{"weekly": "week", "monthly": "month", "yearly": "year"}[deref(t.Freq)]
		parts := []string{every(deref(t.Interval), unit)}
		if t.ByWeekday != nil {
			parts = append(parts, "on "+pick(t.ByWeekday, weekdays))
		}
		if t.Nth != nil {
			parts = append(parts, fmt.Sprintf("(occurrence %d)", *t.Nth))
		}
		if t.ByMonthDay != nil {
			parts = append(parts, fmt.Sprintf("on day %d", *t.ByMonthDay))
		}
		if t.ByMonth != nil {
			parts = append(parts, "in "+pick(t.ByMonth, months))
		}
		return strings.Join(parts, " ")
	case "min_per_period":
		return fmt.Sprintf("at least %dx per %s", deref(t.Count), deref(t.Period))
	case "counter_delta":
		on := deref(t.EntityID)
		if asset, ok := strings.CutPrefix(on, "odometer:"); ok && asset != "" {
			on = "the odometer"
		}
		base := "every " + schema.Number(deref(t.Threshold))
		if unit := deref(t.Unit); unit != "" {
			base += " " + unit
		}
		base += " on " + on
		if t.OrEvery != nil {
			return base + ", or " + every(t.OrEvery.Every, t.OrEvery.Unit) + ", whichever comes first"
		}
		return base
	case "state_condition":
		value := fmt.Sprint(t.Value)
		if n, ok := t.Value.(float64); ok {
			value = schema.Number(n)
		}
		return "when " + deref(t.EntityID) + " " + deref(t.Op) + " " + value
	case "ha_calendar":
		return fmt.Sprintf("calendar %s, %d days offset", deref(t.EntityID), deref(t.OffsetDays))
	case "one_off":
		return "once on " + deref(t.Date)
	case "kept_bill":
		return "bill " + deref(t.BillID) + " (" + deref(t.Status) + "), due " + deref(t.DueDate)
	case "warranty":
		until := t.ExtendedUntil
		if until == nil {
			until = t.Until
		}
		return "warranty until " + deref(until)
	}
	return ""
}
