package api

import (
	"strconv"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
)

func init() {
	read(contract.OpIntegrationsList, core.ListIntegrations)
	bind(contract.OpIntegrationsSave, func(r *Req[contract.IntegrationKindParams, none, contract.SaveIntegrationRequest]) (contract.Integration, error) {
		return core.SaveIntegration(r.Call.R.Context(), r.Ctx, r.Params.Kind, r.Body)
	})
	bind(contract.OpIntegrationsDelete, func(r *Req[contract.IntegrationKindParams, none, none]) (none, error) {
		return none{}, core.DeleteIntegration(r.Ctx, r.Params.Kind)
	})
	bind(contract.OpIntegrationsTest, func(r *Req[contract.IntegrationKindParams, none, none]) (contract.IntegrationTest, error) {
		return core.TestIntegration(r.Call.R.Context(), r.Ctx, r.Params.Kind)
	})
	bind(contract.OpIntegrationsAreas, func(r *Req[contract.IntegrationKindParams, none, none]) (contract.ListAreasResponse, error) {
		return core.ListAreas(r.Call.R.Context(), r.Ctx, r.Params.Kind)
	})

	picker(contract.OpIntegrationsEntities, "entities", func(q contract.ListEntitiesQuery) map[string]string {
		out := pickerQuery(q.Q)
		if q.Domain != nil && *q.Domain != "" {
			out["domain"] = *q.Domain
		}
		out["limit"] = strconv.FormatInt(q.Limit, 10)
		return out
	})
	plain := func(none) map[string]string { return map[string]string{} }
	picker(contract.OpIntegrationsNotifyServices, "notify-services", plain)
	picker(contract.OpIntegrationsCalendars, "calendars", plain)
	picker(contract.OpIntegrationsDevices, "devices", plain)
	search := func(q contract.ListPickerQuery) map[string]string { return pickerQuery(q.Q) }
	picker(contract.OpIntegrationsTags, "tags", search)
	picker(contract.OpIntegrationsCorrespondents, "correspondents", search)
	picker(contract.OpIntegrationsCustomFields, "custom-fields", search)
	picker(contract.OpIntegrationsGroups, "groups", search)
	picker(contract.OpIntegrationsStoragePaths, "storage-paths", search)
}

func pickerQuery(q *string) map[string]string {
	if q == nil || *q == "" {
		return map[string]string{}
	}
	return map[string]string{"q": *q}
}

// picker binds a read-only question to the adapter of the kind. What the adapter answers is passed on as it is.
func picker[Q, R any](e contract.Endpoint[contract.IntegrationKindParams, Q, none, R], operation string, query func(Q) map[string]string) {
	bind(contract.Endpoint[contract.IntegrationKindParams, Q, none, any]{Meta: e.Meta}, func(r *Req[contract.IntegrationKindParams, Q, none]) (any, error) {
		return core.QueryIntegration(r.Call.R.Context(), r.Ctx, r.Params.Kind, operation, query(r.Query))
	})
}
