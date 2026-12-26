package vehicles

import (
	"encoding/json/jsontext"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/pure.json.gz", map[string]any{
		"odometerSignalKey": OdometerKey,
		"assetIdOfOdometerKey": func(key string) *string {
			if id, ok := AssetIDOfOdometerKey(key); ok {
				return &id
			}
			return nil
		},
		"fuelStretches":      Stretches,
		"averageConsumption": AverageConsumption,
		"pricePerUnitMinor": func(f Fill) *float64 {
			return PricePerUnit(f.AmountMinor, f.Quantity)
		},
		"distanceBetween": DistanceBetween,
		"distanceByMonth": DistanceByMonth,
		"monthsBetween":   MonthsBetween,
		"round1":          Round1,
		"treadWarning":    TreadWarning,
		"tireAgeYears":    TireAge,
		"tireSetDistance": TireDistance,
		// Only the web app uses these, and the dashboard of the tasks the last one.
	}, "averageCostPerDistance", "isValidDot", "parseDot", "knownOdometerAsset", "odometerAssetOfTrigger")
}

func TestModelCheckAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/model.json.gz", map[string]any{
		"checkModelFile": func(file struct {
			Bytes []byte `json:"$bytes"`
		}) map[string]any {
			check := CheckModel(file.Bytes)
			if check.Code == "" {
				return map[string]any{"ok": true, "nodes": check.Nodes}
			}
			out := map[string]any{"ok": false, "code": check.Code}
			if check.Extension != "" {
				out["extension"] = check.Extension
			}
			return out
		},
	})
}

func TestFlattenChecksWhatItCutsOut(t *testing.T) {
	deep := func(inner string) []byte {
		return []byte(`{"a":` + strings.Repeat("[", 3*maxDepth) + inner + strings.Repeat("]", 3*maxDepth) + `}`)
	}
	for _, c := range []struct {
		text  []byte
		valid bool
	}{
		{deep(``), true},
		{deep(`"]}\"[",{"b":1}`), true},
		{deep(`1,`), false},
		{deep(`}`), false},
		{[]byte(`{"a":` + strings.Repeat("[", maxDepth) + strings.Repeat("]", maxDepth-1) + `}`), false},
		{[]byte(`{"a":[1` + strings.Repeat("[", maxDepth) + strings.Repeat("]", maxDepth) + `]}`), false},
	} {
		flat, ok := flatten(c.text)
		if got := ok && jsontext.Value(flat).IsValid(asParsed...); got != c.valid {
			t.Errorf("%.40s: valid %v, want %v", c.text[len(c.text)/2-20:], got, c.valid)
		}
	}
}
