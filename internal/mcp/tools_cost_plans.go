package mcp

import (
	"cmp"
	"fmt"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// Cost tags, budgets and recurring costs.

var listCostTags = &tool{
	name:        "list_cost_tags",
	title:       "List cost tags",
	description: "The tags cost entries can carry (for example a holiday, a tax return, a gift), by name, each with its colour key and the number of entries that carry it. Use a name or id as the tag of create_cost, list_costs and cost_summary. An unknown name is an error, not a new tag: save_cost_tag creates one.",
	mode:        reading,
	input:       fields{},
	run: handle(func(s *session, _ struct{}) (result, error) {
		tags, err := get(s, contract.OpCostTagsList, nil)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(tags.Items), "cost tag") + ".",
			data: row{{"tags", rows(tags.Items, func(t contract.CostTag) row {
				return row{{"id", t.ID}, {"name", t.Name}, {"color", t.Color}, {"entries", t.EntryCount}}
			})}},
		}, nil
	}),
}

var saveCostTag = &tool{
	name:        "save_cost_tag",
	title:       "Create or change a cost tag",
	description: "Without tag creates a cost tag (name required); with tag (name or id) renames or recolours it.",
	mode:        creating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"tag", text()},
		{"name", text()},
		{"color", enum(contract.CostTagColors...).opt()},
	},
	run: handle(func(s *session, in struct {
		Tag   string  `json:"tag"`
		Name  *string `json:"name"`
		Color *string `json:"color"`
	}) (result, error) {
		b := body{}
		b.set("name", in.Name).set("color", in.Color)
		var saved contract.CostTag
		verb := "Created"
		if in.Tag != "" {
			verb = "Saved"
			tag, err := s.resolveTag(in.Tag)
			if err != nil {
				return result{}, err
			}
			if b, err = changes(b); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpCostTagsUpdate, b, tag.ID); err != nil {
				return result{}, err
			}
		} else {
			if _, err := need(in.Name, "name", "a cost tag"); err != nil {
				return result{}, err
			}
			var err error
			if saved, err = send(s, contract.OpCostTagsCreate, b); err != nil {
				return result{}, err
			}
		}
		return result{
			summary: verb + " the cost tag \"" + saved.Name + "\".",
			data:    row{{"id", saved.ID}, {"name", saved.Name}, {"color", saved.Color}},
		}, nil
	}),
}

func budgetRow(b contract.CostBudget) row {
	var active any
	if !b.Active {
		active = false
	}
	return row{
		{"id", b.ID},
		{"book", b.BookName},
		{"category", b.Category},
		{"period", b.Period},
		{"budget", money(b.AmountMinor, b.Currency)},
		{"active", active},
	}
}

var getBudgetStatus = &tool{
	name:        "get_budget_status",
	title:       "Budget status",
	description: "Where the household's cost budgets stand. A budget is a limit for a book, a category or both per calendar month or year (save_cost_budget). For every active budget: what was spent in the period (entries that count as an expense, refunds netted off, in the budget's currency), what is left, the whole percent used and a state: ok, warning from 80 % or exceeded from 100 %. Monthly budgets are measured for month (1 to 12) of year, yearly ones for the whole year; both default to today. The budgets with the highest use come first. Paused budgets are listed apart as inactive. Members are notified at 80 and 100 %.",
	mode:        reading,
	input: fields{
		{"year", safeInt().min(1990).max(2200).opt()},
		{"month", safeInt().min(1).max(12).opt()},
	},
	run: handle(func(s *session, in struct {
		Year  *int64 `json:"year"`
		Month *int64 `json:"month"`
	}) (result, error) {
		status, err := get(s, contract.OpCostBudgetsStatus, query{"year": in.Year, "month": in.Month})
		if err != nil {
			return result{}, err
		}
		all, err := get(s, contract.OpCostBudgetsList, nil)
		if err != nil {
			return result{}, err
		}
		slices.SortStableFunc(status.Items, func(a, b contract.CostBudgetStatusItem) int {
			return cmp.Or(cmp.Compare(b.PercentUsed, a.PercentUsed), cmp.Compare(a.PeriodFrom, b.PeriodFrom))
		})
		flagged := 0
		for _, i := range status.Items {
			if i.State != "ok" {
				flagged++
			}
		}
		summary := fmt.Sprintf("%s for %d-%02d", plural(len(status.Items), "active budget"), status.Year, status.Month)
		if flagged > 0 {
			summary += fmt.Sprintf(": %d at 80 %% or more", flagged)
		}
		var inactive any
		if paused := slices.DeleteFunc(all.Items, func(b contract.CostBudget) bool { return b.Active }); len(paused) > 0 {
			inactive = rows(paused, budgetRow)
		}
		return result{
			summary: summary + ".",
			data: row{
				{"year", status.Year},
				{"month", status.Month},
				{"budgets", rows(status.Items, func(i contract.CostBudgetStatusItem) row {
					return row{
						{"id", i.Budget.ID}, {"book", i.Budget.BookName}, {"category", i.Budget.Category}, {"period", i.Budget.Period},
						{"from", i.PeriodFrom}, {"to", i.PeriodTo}, {"budget", money(i.Budget.AmountMinor, i.Budget.Currency)},
						{"spent", money(i.SpentMinor, i.Budget.Currency)}, {"remaining", money(i.RemainingMinor, i.Budget.Currency)},
						{"percentUsed", i.PercentUsed}, {"state", i.State},
					}
				})},
				{"inactive", inactive},
			},
		}, nil
	}),
}

var saveCostBudget = &tool{
	name:        "save_cost_budget",
	title:       "Set or change a cost budget",
	description: "Without id sets a budget (period and amount required, and a book, a category or both); with id (from get_budget_status) changes only the fields passed. amount is a decimal in the household currency, category as in list_costs, book a name or id; null removes the book or the category from the scope. active: false pauses the budget.",
	mode:        creating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"id", text()},
		{"book", clearable()},
		{"category", oneOf(contract.CostCategories...).orNull().opt()},
		{"period", enum(contract.CostBudgetPeriods...).opt()},
		{"amount", text()},
		{"active", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		ID       string             `json:"id"`
		Book     schema.Opt[string] `json:"book"`
		Category schema.Opt[string] `json:"category"`
		Period   *string            `json:"period"`
		Amount   *string            `json:"amount"`
		Active   *bool              `json:"active"`
	}) (result, error) {
		book, err := idOf(in.Book, s.bookID)
		if err != nil {
			return result{}, err
		}
		b := body{}
		b.set("bookId", book).set("category", in.Category).set("period", in.Period).set("active", in.Active)
		if in.Amount != nil {
			if b["amountMinor"], err = toMinor(*in.Amount, s.household.Currency); err != nil {
				return result{}, err
			}
		}
		var saved contract.CostBudget
		verb := "Set"
		if in.ID != "" {
			verb = "Saved"
			if b, err = changes(b); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpCostBudgetsUpdate, b, in.ID); err != nil {
				return result{}, err
			}
		} else {
			if err := b.needs("a budget", "period", "period", "amountMinor", "amount"); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpCostBudgetsCreate, b); err != nil {
				return result{}, err
			}
		}
		over := slices.DeleteFunc([]string{or(saved.BookName, ""), or(saved.Category, "")}, func(n string) bool { return n == "" })
		return result{
			summary: verb + " a budget of " + money(saved.AmountMinor, saved.Currency) + " per " + saved.Period + " for " + strings.Join(over, ", ") + ".",
			data:    budgetRow(saved),
		}, nil
	}),
}

// describeRule is "every 2 months on day 31 (the last day of shorter months), from 2026-01-31".
func describeRule(r contract.CostRecurrence) string {
	unit := map[string]string{"monthly": "month", "quarterly": "quarter", "yearly": "year"}[r.Frequency]
	rule := "every " + unit
	if r.Interval != 1 {
		rule = fmt.Sprintf("every %d %ss", r.Interval, unit)
	}
	rule += fmt.Sprintf(" on day %d", r.DayOfMonth)
	if r.DayOfMonth > 28 {
		rule += " (the last day of shorter months)"
	}
	rule += ", from " + r.StartDate
	if r.EndDate != nil && *r.EndDate != "" {
		rule += " to " + *r.EndDate
	}
	return rule
}

func recurrenceRow(r contract.CostRecurrence) row {
	var status, tags, countsAsExpense any
	switch {
	case !r.Active:
		status = "paused"
	case r.NextDate == nil:
		status = "finished"
	}
	if len(r.Tags) > 0 {
		tags = rows(r.Tags, func(t contract.CostTagRef) string { return t.Name })
	}
	if !r.CountsAsExpense {
		countsAsExpense = false
	}
	return row{
		{"id", r.ID},
		{"title", r.Title},
		{"amount", money(r.AmountMinor, r.Currency)},
		{"category", r.Category},
		{"book", r.BookName},
		{"schedule", describeRule(r)},
		{"next", r.NextDate},
		{"lastBooked", r.LastOccurrenceDate},
		{"status", status},
		{"problem", r.LastError},
		{"payee", r.Payee},
		{"paidBy", r.PaidByName},
		{"split", r.SplitMode},
		{"asset", r.AssetName},
		{"room", r.RoomName},
		{"tags", tags},
		{"countsAsExpense", countsAsExpense},
	}
}

var listCostRecurrences = &tool{
	name:        "list_cost_recurrences",
	title:       "List recurring costs",
	description: "The costs that repeat on their own (rent, an insurance premium, a subscription), set up with save_cost_recurrence. Each is the template of an entry (amount, category, book, payer, split, tags) and a schedule; hauswart books an entry with source recurring on every date the schedule falls due, so do not book those by hand: check list_costs first. Shows the next date, the newest occurrence booked and, when a booking failed, why (book_archived: the book is closed, move the recurring cost to another one). active true lists the ones that book, false the paused and finished ones.",
	mode:        reading,
	input:       fields{{"active", boolean().opt()}},
	run: handle(func(s *session, in struct {
		Active *bool `json:"active"`
	}) (result, error) {
		list, err := get(s, contract.OpCostRecurrencesList, query{"active": in.Active})
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(list.Items), "recurring cost") + ".",
			data:    row{{"recurrences", rows(list.Items, recurrenceRow)}},
		}, nil
	}),
}

var saveCostRecurrence = &tool{
	name:        "save_cost_recurrence",
	title:       "Set up or change a recurring cost",
	description: "Without id sets up a recurring cost (title, amount, category, frequency and startDate required); with id (from list_cost_recurrences) changes only the fields passed, for the entries booked from now on. The entry fields are those of create_cost. Booked every interval (default 1) months, quarters or years on dayOfMonth (default: the day of startDate) from startDate to endDate; a startDate in the past books the missed occurrences at once. active: false pauses it, true resumes from today.",
	mode:        creating,
	scopes:      []string{"costs:write"},
	input: fields{
		{"id", text()},
		{"title", text()},
		{"amount", text()},
		{"currency", text()},
		{"category", oneOf(contract.CostCategories...).opt()},
		{"frequency", enum(contract.CostRecurrenceFrequencies...).opt()},
		{"interval", integer().opt()},
		{"dayOfMonth", integer().opt()},
		{"startDate", date().opt()},
		{"endDate", date().orNull().opt()},
		{"book", text()},
		{"asset", clearable()},
		{"room", clearable()},
		{"payee", clearable()},
		{"notes", clearable().desc("Markdown")},
		{"paidBy", text()},
		{"split", enum("ownership", "equal", "none").opt()},
		{"participants", array(str()).opt()},
		{"tags", array(str()).opt()},
		{"active", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		ID           string             `json:"id"`
		Title        *string            `json:"title"`
		Amount       *string            `json:"amount"`
		Currency     *string            `json:"currency"`
		Category     *string            `json:"category"`
		Frequency    *string            `json:"frequency"`
		Interval     *int64             `json:"interval"`
		DayOfMonth   *int64             `json:"dayOfMonth"`
		StartDate    *string            `json:"startDate"`
		EndDate      schema.Opt[string] `json:"endDate"`
		Book         schema.Opt[string] `json:"book"`
		Asset        schema.Opt[string] `json:"asset"`
		Room         schema.Opt[string] `json:"room"`
		Payee        schema.Opt[string] `json:"payee"`
		Notes        schema.Opt[string] `json:"notes"`
		PaidBy       string             `json:"paidBy"`
		Split        *string            `json:"split"`
		Participants []string           `json:"participants"`
		Tags         []string           `json:"tags"`
		Active       *bool              `json:"active"`
	}) (result, error) {
		b := body{}
		b.set("title", in.Title).set("currency", in.Currency).set("category", in.Category).set("frequency", in.Frequency).
			set("interval", in.Interval).set("dayOfMonth", in.DayOfMonth).set("startDate", in.StartDate).set("endDate", in.EndDate).
			set("payee", in.Payee).set("notes", in.Notes).set("splitMode", in.Split).set("active", in.Active)
		for _, ref := range []struct {
			key string
			ref schema.Opt[string]
			id  func(string) (string, error)
		}{{"assetId", in.Asset, s.assetID}, {"roomId", in.Room, s.roomID}, {"bookId", in.Book, s.bookID}} {
			id, err := idOf(ref.ref, ref.id)
			if err != nil {
				return result{}, err
			}
			b.set(ref.key, id)
		}
		var err error
		if in.PaidBy != "" {
			if b["paidByUserId"], err = s.resolveUser(in.PaidBy); err != nil {
				return result{}, err
			}
		}
		if in.Participants != nil {
			ids := make([]string, len(in.Participants))
			for i, ref := range in.Participants {
				if ids[i], err = s.resolveUser(ref); err != nil {
					return result{}, err
				}
			}
			b["participantIds"] = ids
			if in.Split == nil {
				b["splitMode"] = "equal"
			}
		}
		tags, err := s.tagIDs(in.Tags)
		if err != nil {
			return result{}, err
		}
		b.set("tagIds", tags)
		if in.Amount != nil {
			currency := s.household.Currency
			switch {
			case in.Currency != nil:
				currency = *in.Currency
			case in.ID != "":
				current, err := get(s, contract.OpCostRecurrencesGet, nil, in.ID)
				if err != nil {
					return result{}, err
				}
				currency = current.Currency
			}
			if b["amountMinor"], err = toMinor(*in.Amount, currency); err != nil {
				return result{}, err
			}
		}
		var saved contract.CostRecurrence
		verb := "Set up"
		if in.ID != "" {
			verb = "Saved"
			if b, err = changes(b); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpCostRecurrencesUpdate, b, in.ID); err != nil {
				return result{}, err
			}
		} else {
			if err := b.needs("a recurring cost", "title", "title", "amountMinor", "amount", "category", "category",
				"frequency", "frequency", "startDate", "startDate"); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpCostRecurrencesCreate, b); err != nil {
				return result{}, err
			}
		}
		return result{
			summary: fmt.Sprintf("%s \"%s\": %s %s; next %s.", verb, saved.Title, money(saved.AmountMinor, saved.Currency),
				describeRule(saved), or(saved.NextDate, "none")),
			data: recurrenceRow(saved),
		}, nil
	}),
}
