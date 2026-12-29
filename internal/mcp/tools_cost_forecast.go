package mcp

import (
	"fmt"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func forecastRow(i contract.CostForecastItem) row {
	var amount, times, next, total, sameAs, life any
	if i.AmountMinor != nil {
		amount = money(*i.AmountMinor, i.Currency)
	}
	if len(i.Payments) > 0 {
		times, next = len(i.Payments), i.Payments[0].Date
		total = money(i.TotalMinor, i.Currency)
	}
	known := 0
	for _, p := range i.Payments {
		if p.Certain {
			known++
		}
	}
	certainty := "estimated"
	switch {
	case len(i.Payments) > 0 && known == len(i.Payments):
		certainty = "known"
	case known > 0:
		certainty = fmt.Sprintf("known for %d of %d", known, len(i.Payments))
	}
	if i.DuplicateOf != nil {
		sameAs = i.DuplicateOf.Source + " \"" + i.DuplicateOf.Title + "\""
	}
	if i.Life != nil {
		life = fmt.Sprintf("%d years from %s: %s", i.Life.Years, i.Life.Since, i.Life.Until)
	}
	return row{
		{"source", i.Source},
		{"ref", i.Ref},
		{"title", i.Title},
		{"payee", i.Payee},
		{"area", i.Area},
		{"asset", i.AssetName},
		{"amount", amount},
		{"basis", i.Basis},
		{"basedOn", i.BasedOn},
		{"times", times},
		{"next", next},
		{"total", total},
		{"certainty", certainty},
		{"life", life},
		{"sameAs", sameAs},
		{"decided", i.Choice},
	}
}

var getCostForecast = &tool{
	name:        "get_cost_forecast",
	title:       "Cost forecast",
	description: "What the next 12 months will cost: recurring costs, insurance premiums, open bills, payments that repeat in the booked entries (history), tasks with a cost (their expectedCost, else what they cost before, else the parts to buy) and devices at the end of their expected life (replacement). No everyday spending. known amounts are agreed, estimated ones are guesses: keep them apart when you answer. notCounted says why in state; a duplicate is the same payment as sameAs. overdueDevices can fail any day and are only in possible. A device needs a purchaseDate or installedDate, and a replacementCost unless its purchase was booked (update_asset).",
	mode:        reading,
	input:       fields{},
	run: handle(func(s *session, _ struct{}) (result, error) {
		f, err := get(s, contract.OpCostForecastGet, nil)
		if err != nil {
			return result{}, err
		}
		counted, left, overdue := []row{}, []row{}, []row{}
		for _, i := range f.Items {
			switch i.State {
			case contract.CostForecastStateCounted:
				counted = append(counted, forecastRow(i))
			case contract.CostForecastStatePossible:
				overdue = append(overdue, forecastRow(i))
			default:
				left = append(left, append(row{{"state", i.State}}, forecastRow(i)...))
			}
		}
		known, estimated := money(f.CertainMinor, f.Currency), money(f.EstimatedMinor, f.Currency)
		return result{
			summary: fmt.Sprintf("%s to %s: %s, of which %s known and %s estimated.", f.From, f.To,
				money(f.CertainMinor+f.EstimatedMinor, f.Currency), known, estimated),
			data: row{
				{"from", f.From},
				{"to", f.To},
				{"known", known},
				{"estimated", estimated},
				{"possible", money(f.PossibleMinor, f.Currency)},
				{"areas", rows(f.Areas, func(a contract.CostForecastArea) row {
					return row{{"area", a.Area}, {"known", money(a.CertainMinor, f.Currency)}, {"estimated", money(a.EstimatedMinor, f.Currency)}}
				})},
				{"months", rows(f.Months, func(m contract.CostForecastMonth) row {
					return row{{"month", m.Month}, {"known", money(m.CertainMinor, f.Currency)}, {"estimated", money(m.EstimatedMinor, f.Currency)}}
				})},
				{"counted", counted},
				{"notCounted", left},
				{"overdueDevices", overdue},
				{"devicesWithoutDate", rows(f.AssetsWithoutDate, func(a contract.CostForecastAssetsWithoutDate) row {
					return row{{"id", a.ID}, {"name", a.Name}}
				})},
			},
		}, nil
	}),
}

var decideCostForecast = &tool{
	name:        "decide_cost_forecast",
	title:       "Leave out or count a line of the cost forecast",
	description: "exclude takes a line of get_cost_forecast out of the totals, for the whole household; include counts a duplicate; null takes that back. Only when a person asked for it.",
	mode:        updating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"source", enum(contract.CostForecastSources...)},
		{"ref", str()},
		{"choice", enum(contract.CostForecastChoices...).orNull()},
	},
	run: handle(func(s *session, in struct {
		Source string             `json:"source"`
		Ref    string             `json:"ref"`
		Choice schema.Opt[string] `json:"choice"`
	}) (result, error) {
		b := body{"source": in.Source, "ref": in.Ref, "choice": in.Choice.V}
		if _, err := send(s, contract.OpCostForecastChoose, b); err != nil {
			return result{}, err
		}
		summary := "The forecast decides about this line by itself again."
		switch deref(in.Choice.V) {
		case contract.CostForecastChoiceExclude:
			summary = "The line is left out of the forecast."
		case contract.CostForecastChoiceInclude:
			summary = "The line counts in the forecast."
		}
		return result{summary: summary, data: row{{"source", in.Source}, {"ref", in.Ref}, {"choice", in.Choice.V}}}, nil
	}),
}
