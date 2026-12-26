package kept

import (
	"cmp"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"testing"

	"github.com/orellbuehler/hauswart/internal/golden"
)

func TestAgainstTypeScript(t *testing.T) {
	golden.Replay(t, "testdata/kept.json.gz", map[string]any{
		"billTitle": billTitle,
		"normalizeBaseUrl": func(raw string) (string, error) {
			address, ok := webAddress(raw)
			if !ok {
				return "", fail("invalid_url", "")
			}
			return address, nil
		},
		"parseConfig":  parseConfig,
		"storedConfig": storedConfig,
		"taskStatusOf": taskStatusOf,
		// The ids are an array or a set.
		"transactionToAssetSuggestion": func(tx transaction, purchases jsontext.Value, options struct {
			MinPriceMinor *int64 `json:"minPriceMinor"`
		}) (*assetSuggestion, error) {
			var ids []string
			var set struct {
				IDs []string `json:"$set"`
			}
			var err error
			if purchases.Kind() == '[' {
				err = json.Unmarshal(purchases, &ids)
			} else {
				err = json.Unmarshal(purchases, &set)
				ids = set.IDs
			}
			return transactionToAssetSuggestion(tx, ids, *cmp.Or(options.MinPriceMinor, new(int64(assetMinPrice)))), err
		},
		"transactionToCostSeed": transactionToCostSeed,
		// The sync makes the task of a bill from billTitle and taskStatusOf.
	}, "billToTaskSeed")
}
