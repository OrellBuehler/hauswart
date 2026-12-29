// Package forecast works out what is likely to be paid from what was booked and what is known: payments that repeat, which
// of two lines are the same payment, and how long a device lasts. It is pure: no clock, no database.
package forecast

import (
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/js"
)

// The years are those of the life table Swiss landlord and tenant associations agreed on (Paritätische Lebensdauertabelle
// of HEV and MV); smoke detectors are replaced after ten years (EN 14604). The first match wins, so the narrower word
// comes first: a heat pump dryer is a dryer.
var usualLives = []struct {
	years int64
	words []string
}{
	{15, []string{"tumbler", "wäschetrockner", "waschtrockner", "tumble dryer", "clothes dryer"}},
	{15, []string{"waschmaschine", "waschturm", "washing machine"}},
	{15, []string{"geschirrspüler", "geschirrspülmaschine", "spülmaschine", "abwaschmaschine", "dishwasher"}},
	{15, []string{"gefrierschrank", "gefriertruhe", "tiefkühler", "tiefkühlschrank", "tiefkühltruhe", "freezer"}},
	{10, []string{"kühlschrank", "kühl-gefrier", "kühlgefrier", "fridge", "refrigerator"}},
	{10, []string{"steamer", "dampfgarer"}},
	{15, []string{"mikrowelle", "microwave"}},
	{10, []string{"dampfabzug", "dunstabzug", "cooker hood", "extractor hood", "range hood"}},
	{15, []string{"backofen", "kochherd", "kochfeld", "glaskeramik", "induktionsherd", "elektroherd", "cooktop", "oven", "stove"}},
	{15, []string{"klimaanlage", "klimagerät", "air condition"}},
	{20, []string{"wärmepumpe", "heat pump"}},
	{20, []string{"boiler", "wassererwärmer", "water heater"}},
	{20, []string{"heizkessel", "ölheizung", "gasheizung", "umwälzpumpe"}},
	{20, []string{"komfortlüftung", "wohnungslüftung", "lüftungsanlage"}},
	{15, []string{"sonnenstore", "markise", "awning"}},
	{25, []string{"lamellenstore", "rollladen", "rolladen"}},
	{20, []string{"gegensprechanlage", "intercom"}},
	{20, []string{"dusch-wc", "closomat"}},
	{10, []string{"rauchmelder", "rauchwarnmelder", "smoke detector", "smoke alarm"}},
}

// attached are words for something that belongs to a device and is no such device: "Steckdose Waschmaschine".
var attached = []string{"sensor", "thermometer", "steckdose", "plug", "filter", "schalter", "switch", "fernbedienung", "remote",
	"kamera", "camera", "batterie", "battery", "zubehör"}

// UsualLife is how many years a device lasts, judged by what it is called; 0 for one that is not known.
func UsualLife(name, category string) int64 {
	text := js.NameKey(name + " " + category)
	has := func(word string) bool { return strings.Contains(text, word) }
	if slices.ContainsFunc(attached, has) {
		return 0
	}
	for _, life := range usualLives {
		if slices.ContainsFunc(life.words, has) {
			return life.years
		}
	}
	return 0
}
