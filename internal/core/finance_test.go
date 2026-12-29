package core

import (
	"encoding/json/jsontext"
	"slices"
	"strings"
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

// A suggestion the way the recorded answers have it.
type financeTestRow struct {
	ID               string         `json:"id"`
	ConnectionID     string         `json:"connectionId"`
	UserID           string         `json:"userId"`
	Kind             string         `json:"kind"`
	ProviderRef      string         `json:"providerRef"`
	Payload          jsontext.Value `json:"payloadJson"`
	BillRefs         []string       `json:"billRefsJson"`
	Status           string         `json:"status"`
	AcceptedEntityID *string        `json:"acceptedEntityId"`
}

func financeTestShown(s row.FinanceSuggestion) *financeTestRow {
	return &financeTestRow{s.ID, s.ConnectionID, s.UserID, s.Kind, s.ProviderRef, s.Payload, s.BillRefs, s.Status, s.AcceptedEntityID}
}

func financeTestRows(c *app.Ctx, ids []string) ([]*financeTestRow, error) {
	out := []*financeTestRow{}
	for _, id := range ids {
		s, err := db.Get[row.FinanceSuggestion](c.DB, id)
		if err != nil {
			return nil, err
		}
		out = append(out, financeTestShown(*s))
	}
	return out, nil
}

type financeTestSide struct {
	AmountMinor int64   `json:"amountMinor"`
	Currency    string  `json:"currency"`
	Date        string  `json:"date"`
	Title       string  `json:"title"`
	Payee       *string `json:"payee"`
}

func (s financeTestSide) side() matchSide {
	return matchSide{s.AmountMinor, s.Currency, s.Date, s.Title, s.Payee}
}

// setBillAmounts: the calls were recorded before a bill's task kept the amount (tests/api/v1/costs/forecast.test.ts).
func setBillAmounts(c *app.Ctx, minor *int64, where string, args ...any) error {
	_, err := c.DB.Exec("UPDATE tasks SET expected_cost_minor = ?, expected_cost_currency = iif(? IS NULL, NULL, 'CHF') WHERE "+where,
		append([]any{minor, minor}, args...)...)
	return err
}

func TestFinanceAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/finance.json.gz", map[string]any{
		"acceptLink": func(c *app.Ctx, given financeTestRow) (any, error) {
			s, err := ownSuggestion(c, given.UserID, given.ID)
			if err != nil {
				return nil, err
			}
			entryID, err := acceptLink(c, s)
			if err != nil {
				return nil, err
			}
			s, err = ownSuggestion(c, given.UserID, given.ID)
			return map[string]any{"row": financeTestShown(s), "entryId": entryID}, err
		},
		"acceptSuggestion": func(c *app.Ctx, userID, id string, body contract.AcceptFinanceSuggestionRequest) (any, error) {
			out, err := AcceptSuggestion(c, userID, id, body)
			if err != nil {
				return nil, err
			}
			if err := setBillAmounts(c, nil, "TRUE"); err != nil {
				return nil, err
			}
			return map[string]any{"row": financeTestShown(out.Row), "entity": map[string]string{"type": out.Type, "id": out.ID}}, nil
		},
		"activeBillTasks":         ActiveBillTasks,
		"archiveSettledBillTasks": ArchiveSettledBillTasks,
		"claimSuggestion": func(c *app.Ctx, userID *string, id string, of struct {
			AmountMinor int64   `json:"amountMinor"`
			Currency    string  `json:"currency"`
			CreatedBy   *string `json:"createdBy"`
		}) (any, error) {
			tied, err := claimSuggestion(c, userID, id, of.AmountMinor, of.Currency, of.CreatedBy)
			return map[string]any{"origin": map[string]any{"connectionId": tied.ConnectionID, "ref": tied.Ref, "url": tied.URL}}, err
		},
		"countPendingSuggestions": countPendingSuggestions,
		"dismissSuggestion": func(c *app.Ctx, userID, id string) (*financeTestRow, error) {
			c.User = &app.User{ID: userID}
			if _, err := DismissFinanceSuggestion(c, id); err != nil {
				return nil, err
			}
			s, err := ownSuggestion(c, userID, id)
			return financeTestShown(s), err
		},
		"findMatchingEntry": findMatchingEntry,
		"findSuggestion": func(c *app.Ctx, connectionID, kind, ref string) (*financeTestRow, error) {
			s, err := findSuggestion(c, connectionID, kind, ref)
			if err != nil || s == nil {
				return nil, err
			}
			return financeTestShown(*s), nil
		},
		"getOwnSuggestion": func(c *app.Ctx, userID, id string) (*financeTestRow, error) {
			s, err := ownSuggestion(c, userID, id)
			return financeTestShown(s), err
		},
		"isTiedTo":      isTiedTo,
		"linkedEntries": linkedEntries,
		"listSuggestions": func(c *app.Ctx, userID string, q contract.ListFinanceSuggestionsQuery, page contract.PaginationQuery) (any, error) {
			c.User = &app.User{ID: userID}
			q.Cursor, q.Limit = page.Cursor, page.Limit
			found, err := ListFinanceSuggestions(c, q)
			if err != nil {
				return nil, err
			}
			items, err := financeTestRows(c, mapSlice(found.Items, func(s contract.FinanceSuggestion) string { return s.ID }))
			return contract.Page[*financeTestRow]{Items: items, NextCursor: found.NextCursor}, err
		},
		"markAccepted": func(c *app.Ctx, id, entityID string) (*financeTestRow, error) {
			if err := markAccepted(c, id, entityID); err != nil {
				return nil, err
			}
			s, err := db.Get[row.FinanceSuggestion](c.DB, id)
			return financeTestShown(*s), err
		},
		"matchSimilarity": func(_ *app.Ctx, a, b financeTestSide) float64 { return matchSimilarity(a.side(), b.side()) },
		// A set of TypeScript keeps the order of the words.
		"matchTokens": func(_ *app.Ctx, text string) []string {
			tokens := matchTokens(text)
			var out []string
			for _, word := range notSlug.Split(withoutMarks(matchUmlauts.Replace(strings.ToLower(text))), -1) {
				if tokens[word] && !slices.Contains(out, word) {
					out = append(out, word)
				}
			}
			return out
		},
		"matchingCostSuggestions": func(c *app.Ctx, userID string, of contract.FinanceMatchesQuery) ([]*financeTestRow, error) {
			c.User = &app.User{ID: userID}
			found, err := FinanceMatches(c, of)
			if err != nil {
				return nil, err
			}
			return financeTestRows(c, mapSlice(found.Items, func(s contract.FinanceMatchesResponseItem) string { return s.ID }))
		},
		"recordSuggestion": func(c *app.Ctx, in struct {
			ConnectionID string         `json:"connectionId"`
			UserID       string         `json:"userId"`
			Kind         string         `json:"kind"`
			ProviderRef  string         `json:"providerRef"`
			Payload      jsontext.Value `json:"payload"`
			BillRefs     []string       `json:"billRefs"`
		}, status *string) (any, error) {
			s, created, err := RecordSuggestion(c, SuggestionInput{ConnectionID: in.ConnectionID, UserID: in.UserID, Kind: in.Kind,
				ProviderRef: in.ProviderRef, Payload: in.Payload, BillRefs: in.BillRefs, Status: or(status, "")})
			return map[string]any{"row": financeTestShown(s), "created": created}, err
		},
		"suggestionDecided": func(_ *app.Ctx, status string) map[string]string {
			return map[string]string{"$error": "ApiError", "message": app.AsError(suggestionDecided(status)).Message}
		},
		"suggestionsCoveringBill": func(c *app.Ctx, connectionID, billRef string) ([]*financeTestRow, error) {
			found, err := SuggestionsCoveringBill(c, connectionID, billRef)
			return mapSlice(found, financeTestShown), err
		},
		"textSimilarity": func(_ *app.Ctx, a, b string) float64 { return textSimilarity(a, b) },
		"transactionMatchesEntry": func(_ *app.Ctx, entry, transaction financeTestSide) bool {
			return transactionMatchesEntry(entry.side(), transaction.side())
		},
		"upsertFinanceBillTask": func(c *app.Ctx, in struct {
			ConnectionID string  `json:"connectionId"`
			Kind         string  `json:"kind"`
			OwnerID      string  `json:"ownerId"`
			BillID       string  `json:"billId"`
			Title        string  `json:"title"`
			DueDate      string  `json:"dueDate"`
			Status       string  `json:"status"`
			AmountMinor  *int64  `json:"amountMinor"`
			Currency     string  `json:"currency"`
			URL          *string `json:"url"`
		}) (any, error) {
			ref := in.ConnectionID + ":" + in.BillID
			if err := setBillAmounts(c, in.AmountMinor, "external_ref = ?", ref); err != nil {
				return nil, err
			}
			outcome, taskID, err := UpsertFinanceBillTask(c, BillTaskInput(in))
			if err := setBillAmounts(c, nil, "TRUE"); err != nil {
				return nil, err
			}
			return map[string]any{"outcome": outcome, "taskId": taskID}, err
		},
		// insertLinkSuggestion is part of RecordSuggestion here, payloadOf the schema wireSuggestions picks by kind.
	}, "insertLinkSuggestion", "payloadOf")
}
