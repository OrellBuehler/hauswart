package api

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	list(contract.OpFinanceSuggestionsList, core.ListFinanceSuggestions)
	list(contract.OpFinanceMatches, core.FinanceMatches)
	update(contract.OpFinanceSuggestionsAccept, core.AcceptFinanceSuggestion)
	get(contract.OpFinanceSuggestionsDismiss, core.DismissFinanceSuggestion)
	bind(contract.OpFinanceSync, func(r *Req[none, none, none]) (contract.FinanceSync, error) {
		// A run that was started is finished, also when the caller stops waiting for it.
		return core.SyncFinance(context.WithoutCancel(r.Call.R.Context()), r.Ctx)
	})

	plain := func(none) map[string]string { return map[string]string{} }
	picker(contract.OpIntegrationsCategories, "categories", plain)
	picker(contract.OpIntegrationsAccounts, "accounts", plain)
}
