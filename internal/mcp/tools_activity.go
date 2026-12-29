package mcp

import (
	"math/big"
	"strconv"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

// activityValues is one side of a change in words: amounts as decimals, shares in percent, people and records by name.
func activityValues(kind string, values []contract.ActivityValue) any {
	if len(values) == 0 {
		return nil
	}
	return joined(values, func(v contract.ActivityValue) string {
		text := v.Value
		switch n, err := strconv.ParseInt(v.Value, 10, 64); {
		case kind == contract.ActivityValueTypeReference && v.Label != nil:
			return *v.Label
		case kind == contract.ActivityValueTypeMoney && err == nil && v.Currency != nil:
			text = money(n, *v.Currency)
		case kind == contract.ActivityValueTypeShare && err == nil:
			text = strings.TrimSuffix(strings.TrimRight(big.NewRat(n, 100).FloatString(2), "0"), ".") + "%"
		}
		if v.Label != nil {
			return *v.Label + ": " + text
		}
		return text
	})
}

func activityRow(e contract.ActivityEntry) row {
	by := "nobody"
	if e.Actor != nil {
		by = e.Actor.DisplayName
	}
	var of, more any
	if e.Parent != nil {
		of = row{{"type", e.Parent.EntityType}, {"id", e.Parent.EntityID}, {"title", e.Parent.Title}}
	}
	if e.Related > 0 {
		more = row{{"entries", e.Related}, {"action", e.BatchID}}
	}
	return row{
		{"id", e.ID}, {"at", e.At.ISO()}, {"by", by}, {"via", e.Source}, {"token", e.TokenName}, {"did", e.Action},
		{"type", e.EntityType}, {"entityId", e.EntityID}, {"title", e.Title}, {"of", of},
		{"changes", rows(e.Changes, func(c contract.ActivityChange) row {
			return row{{"field", c.Field}, {"from", activityValues(c.Type, c.Before)}, {"to", activityValues(c.Type, c.After)}, {"shortened", flag(c.Cut)}}
		})},
		{"more", more},
	}
}

var listActivity = &tool{
	name:  "list_activity",
	title: "Activity log",
	description: "Who added, changed or deleted what, newest first, with the values before (`from`) and after (`to`), also what assistants did (`via`). " +
		"A change without values is of something the log does not keep (a secret, a comment). `more` counts what else the action touched. Read-only: nothing is undone.",
	mode: reading,
	input: fields{
		{"q", text().desc("Part of its name")},
		{"type", oneOf(contract.ActivityEntityTypes...).opt().desc("e.g. task, asset, cost_entry, doc_page")},
		{"entityId", text().desc("History of one record; with `type`")},
		{"by", text().desc("Name, id or `me`")},
		{"via", oneOf(contract.ActivitySources...).opt().desc("e.g. assistant, web")},
		{"did", oneOf(contract.ActivityActions...).opt().desc("e.g. deleted")},
		{"from", date().opt()},
		{"to", date().opt()},
		{"action", text().desc("All of one action, from `more`")},
		{"id", text().desc("Only this entry, `shortened` texts whole")},
		{"limit", integer().def(20)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Q        *string `json:"q"`
		Type     *string `json:"type"`
		EntityID *string `json:"entityId"`
		By       *string `json:"by"`
		Via      *string `json:"via"`
		Did      *string `json:"did"`
		From     *string `json:"from"`
		To       *string `json:"to"`
		Action   *string `json:"action"`
		ID       *string `json:"id"`
		Limit    int64   `json:"limit"`
		Cursor   *string `json:"cursor"`
	}) (result, error) {
		if in.ID != nil {
			entry, err := get(s, contract.OpActivityGet, nil, *in.ID)
			if err != nil {
				return result{}, err
			}
			return result{summary: "One entry of the activity log.", data: activityRow(entry)}, nil
		}
		var by *string
		if in.By != nil {
			id, err := s.resolveUser(*in.By)
			if err != nil {
				return result{}, err
			}
			by = &id
		}
		page, err := get(s, contract.OpActivityList, query{"q": in.Q, "entityType": in.Type, "entityId": in.EntityID,
			"actorId": by, "source": in.Via, "action": in.Did, "from": in.From, "to": in.To, "batchId": in.Action, "limit": in.Limit, "cursor": in.Cursor})
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "entry", "entries") + "." + moreHint(page.NextCursor),
			data:    row{{"entries", rows(page.Items, activityRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}
