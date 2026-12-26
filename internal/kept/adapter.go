// Package kept is the adapter of Kept, a personal finance app. A person connects their own: its transactions and paid
// bills become finance suggestions, its open bills tasks, and entries booked from it get a link back there. Nothing
// happens until a person saves a connection.
package kept

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"maps"
	"os"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const (
	kind = "kept"
	// linkSource is the source of the back-links written to Kept, part of a link's identity there.
	linkSource = "hauswart"
)

// Register puts the adapter into the core's seams and returns the function that takes it out again. The server also
// runs Jobs.
func Register() (remove func()) {
	removers := []func(){
		core.Integrations.Register(kind, core.Integration{
			Kind:            kind,
			Capabilities:    []string{"categories", "accounts"},
			Validate:        validate,
			CheckReferences: checkBooks,
			Test:            test,
			Operations:      map[string]core.IntegrationOperation{"categories": categories, "accounts": accounts},
		}),
		core.FinanceProviders.Register(kind, core.FinanceProvider{Kind: kind, Sync: syncConnection}),
		core.OnConnectionChanged.On(connectionChanged),
		core.OnFinanceLinksPending.On(linksPending),
	}
	return func() {
		for _, r := range removers {
			r()
		}
	}
}

// config is what a person decides about their connection. Everything is opt-in: nothing is read from a category that is
// not mapped, and no bill reaches the household unless BillTasks is on.
type config struct {
	// CategoryMap: Kept category id to the cost category its transactions are offered as.
	CategoryMap map[string]string `json:"categoryMap"`
	// PurchaseCategoryIDs: categories whose outgoing payments are offered as inventory entries.
	PurchaseCategoryIDs []string `json:"purchaseCategoryIds"`
	// AutoAcceptCategoryIDs: mapped categories whose transactions become cost entries without asking.
	AutoAcceptCategoryIDs []string `json:"autoAcceptCategoryIds"`
	// CategoryBookMap: category id to the cost book its transactions go to; DefaultBookID is for the others and for bills.
	CategoryBookMap map[string]string `json:"categoryBookMap"`
	DefaultBookID   *string           `json:"defaultBookId,omitzero"`
	// BillTasks: open bills become tasks that show creditor, number, amount and due date to the whole household.
	BillTasks          bool     `json:"billTasks"`
	BillCreditorFilter []string `json:"billCreditorFilter"`
	// BillCostCategory: paid invoices that no mapped transaction covers are offered as costs of this category.
	BillCostCategory  *string `json:"billCostCategory,omitzero"`
	AssignBillTasksTo string  `json:"assignBillTasksTo"`
	// SyncFrom is the earliest booking date to read; 1 January of the current year without.
	SyncFrom *string `json:"syncFrom,omitzero"`
}

var configSchema = func() *schema.S {
	trimmed := func(n int) *schema.S { return str(schema.Check{Op: schema.OpTrim}, minLen(1), maxLen(n)) }
	categoryID, bookID := trimmed(128), trimmed(64)
	ids := func(n int, item *schema.S) *schema.S {
		return &schema.S{K: schema.Array, Elem: item, Checks: []schema.Check{maxLen(n)}}
	}
	record := func(value *schema.S) *schema.S {
		return &schema.S{K: schema.Record, Next: categoryID, Elem: value, Checks: []schema.Check{
			{Op: schema.OpRefine, Test: func(v any) bool { return len(v.(*schema.Obj).Keys) <= 200 }},
		}}
	}
	defaulted := func(name, value string, s *schema.S) schema.Field {
		return schema.Field{Name: name, In: schema.InDefaulted, S: &schema.S{K: schema.Default, Elem: s, Default: value}}
	}
	optional := func(name string, s *schema.S) schema.Field {
		return schema.Field{Name: name, In: schema.InOptional, OutOptional: true, S: &schema.S{K: schema.Optional, Elem: s}}
	}
	costCategory := oneOf(contract.CostCategories...)
	return object(
		defaulted("categoryMap", "{}", record(costCategory)),
		defaulted("purchaseCategoryIds", "[]", ids(100, categoryID)),
		defaulted("autoAcceptCategoryIds", "[]", ids(200, categoryID)),
		defaulted("categoryBookMap", "{}", record(bookID)),
		optional("defaultBookId", bookID),
		defaulted("billTasks", "false", boolean),
		defaulted("billCreditorFilter", "[]", ids(50, trimmed(200))),
		optional("billCostCategory", costCategory),
		defaulted("assignBillTasksTo", `"owner"`, oneOf("owner")),
		optional("syncFrom", str(that(dates.IsValid))),
	)
}()

func unique(values []string) []string {
	out := []string{}
	for _, v := range values {
		if !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	return out
}

func invalidSettings(message string) error {
	return &core.IntegrationError{Code: "invalid_input", Message: message}
}

// parseConfig checks and completes the settings a person entered; unknown keys are dropped.
func parseConfig(raw jsontext.Value) (out config, err error) {
	invalid := invalidSettings("The settings are not valid.")
	v, err := schema.ParseJSON(raw)
	if err != nil {
		return out, invalid
	}
	out, issues, err := schema.ParseInto[config](configSchema, v)
	if err != nil || len(issues) > 0 {
		return out, invalid
	}
	mapped := func(id string) bool { _, ok := out.CategoryMap[id]; return ok }
	if slices.ContainsFunc(out.AutoAcceptCategoryIDs, func(id string) bool { return !mapped(id) }) {
		return out, invalidSettings("Automatic booking is only possible for mapped categories.")
	}
	maps.DeleteFunc(out.CategoryBookMap, func(id, _ string) bool { return !mapped(id) })
	out.PurchaseCategoryIDs = unique(out.PurchaseCategoryIDs)
	out.AutoAcceptCategoryIDs = unique(out.AutoAcceptCategoryIDs)
	out.BillCreditorFilter = unique(out.BillCreditorFilter)
	return out, nil
}

// storedConfig is the stored settings for a run; settings that cannot be read mean "nothing enabled".
func storedConfig(raw jsontext.Value) config {
	out, err := parseConfig(raw)
	if err != nil {
		logs.Warn("kept.config_unreadable")
		out, _ = parseConfig(jsontext.Value("{}"))
	}
	return out
}

func parsedSettings(settings map[string]any) (config, error) {
	data, err := json.Marshal(settings)
	if err != nil {
		return config{}, err
	}
	return parseConfig(data)
}

func validate(baseURL string, settings map[string]any) (string, map[string]any, error) {
	base, ok := webAddress(baseURL)
	if !ok {
		return "", nil, integrationError(fail("invalid_url", ""))
	}
	cfg, err := parsedSettings(settings)
	if err != nil {
		return "", nil, err
	}
	data, err := json.Marshal(cfg)
	if err != nil {
		return "", nil, err
	}
	var stored map[string]any
	return base, stored, json.Unmarshal(data, &stored)
}

// checkBooks: the cost books the settings name must exist. An archived one is allowed: it counts as none when used.
func checkBooks(c *app.Ctx, settings map[string]any) error {
	cfg, err := parsedSettings(settings)
	if err != nil {
		return err
	}
	var named, missing []string
	for _, id := range slices.Sorted(maps.Keys(cfg.CategoryBookMap)) {
		named = append(named, cfg.CategoryBookMap[id])
	}
	if cfg.DefaultBookID != nil {
		named = append(named, *cfg.DefaultBookID)
	}
	for _, id := range unique(named) {
		book, err := core.FindCostBook(c, id)
		if err != nil {
			return err
		}
		if book == nil {
			missing = append(missing, id)
		}
	}
	if missing != nil {
		return &core.IntegrationError{Code: "invalid_input", Field: "config",
			Message: "Cost book " + strings.Join(missing, ", ") + " does not exist. Choose another book, or none."}
	}
	return nil
}

// appOrigin is the public address of this app, for links in Kept; "" when ORIGIN is not set.
func appOrigin() string {
	origin, _ := webAddress(os.Getenv("ORIGIN"))
	return origin
}

func errorCode(err error) string {
	if f, ok := errors.AsType[*failure](err); ok {
		return f.code
	}
	if known, ok := errors.AsType[*core.IntegrationError](err); ok {
		return known.Code
	}
	if known, ok := errors.AsType[*app.Error](err); ok {
		return known.Code
	}
	return "Error"
}

// describe is the line a person reads about a failure.
func describe(err error) string {
	if f, ok := errors.AsType[*failure](err); ok {
		return f.message
	}
	logs.Error("kept.unexpected_error", err)
	return "An unexpected error occurred."
}

// integrationError is a failure as the core shows it.
func integrationError(err error) *core.IntegrationError {
	if known, ok := errors.AsType[*core.IntegrationError](err); ok {
		return known
	}
	return &core.IntegrationError{Code: errorCode(err), Message: describe(err), Cause: err}
}

// What the adapter needs to be allowed for everything it does.
var wantedScopes = []string{"transactions:read", "bills:read", "links:write", "categories:read"}

func test(ctx context.Context, connection core.ResolvedConnection) core.ConnectionTestResult {
	var who me
	k, err := newClient(connection)
	if err == nil {
		who, err = k.me(ctx)
	}
	if err != nil {
		return core.ConnectionTestResult{Error: integrationError(err)}
	}
	missing := slices.DeleteFunc(slices.Clone(wantedScopes), func(s string) bool { return slices.Contains(who.Token.Scopes, s) })
	return core.ConnectionTestResult{OK: true, Info: map[string]any{
		"defaultCurrency":    who.DefaultCurrency,
		"scopes":             strings.Join(who.Token.Scopes, ","),
		"missingScopes":      strings.Join(missing, ","),
		"categoryRestricted": who.Token.CategoryIDs != nil,
		// Without ORIGIN no links back to this app can be written.
		"backLinks": appOrigin() != "",
	}}
}

// listed reads a whole list for a picker, sorted by name.
func listed[T, W any](ctx context.Context, connection core.ResolvedConnection, path string, item *schema.S, convert func(T) W, name func(W) string) ([]W, error) {
	out := []W{}
	k, err := newClient(connection)
	if err == nil {
		err = each(ctx, k, path, item, nil, func(one T) { out = append(out, convert(one)) })
	}
	if err != nil {
		return nil, integrationError(err)
	}
	slices.SortStableFunc(out, func(a, b W) int { return collate.Compare(name(a), name(b)) })
	return out, nil
}

func categories(ctx context.Context, _ *app.Ctx, connection core.ResolvedConnection, _ map[string]string) (any, error) {
	items, err := listed(ctx, connection, "/categories", categorySchema,
		func(c category) contract.FinanceCategory { return contract.FinanceCategory(c) },
		func(c contract.FinanceCategory) string { return c.Name })
	return contract.ListFinanceCategoriesResponse{Items: items}, err
}

func accounts(ctx context.Context, _ *app.Ctx, connection core.ResolvedConnection, _ map[string]string) (any, error) {
	items, err := listed(ctx, connection, "/accounts", accountSchema,
		func(a account) contract.FinanceAccount { return contract.FinanceAccount(a) },
		func(a contract.FinanceAccount) string { return a.Name })
	return contract.ListFinanceAccountsResponse{Items: items}, err
}
