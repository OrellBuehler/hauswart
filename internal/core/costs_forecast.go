package core

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/forecast"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/money"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// forecastHistoryDays is how far back repeating payments are looked for: two years and the days one may be late.
	forecastHistoryDays = 800
	// forecastPastCosts is how many times a task was done its cost is the average of.
	forecastPastCosts = 3
	// premiumEarlyDays: a premium booked this long before it is due is that premium.
	premiumEarlyDays = 45
)

// everydayCategories are spending people decide on anew each time, or that other lines stand for: a payment that repeats
// in one of them is chance.
var everydayCategories = []string{
	contract.CostCategoryGroceries, contract.CostCategoryDining, contract.CostCategoryLeisure, contract.CostCategoryTravel,
	contract.CostCategoryGifts, contract.CostCategoryPurchase, contract.CostCategoryFuel, contract.CostCategoryRenovation,
	contract.CostCategoryRepair,
}

func costArea(category string) string {
	switch category {
	case contract.CostCategoryInsurance:
		return contract.CostForecastAreaInsurance
	case contract.CostCategoryMaintenance, contract.CostCategoryRepair, contract.CostCategoryRenovation:
		return contract.CostForecastAreaMaintenance
	}
	return contract.CostForecastAreaRegular
}

// forecastLine is a line of the forecast with what it is compared by.
type forecastLine struct {
	contract.CostForecastItem
	words, payees []string
	assetIDs      []string
	once          bool
	// past: a device that is over its expected life already.
	past bool
}

func (l *forecastLine) pay(date string, amount *int64, certain bool) {
	l.Payments = append(l.Payments, contract.CostForecastPayment{Date: date, AmountMinor: amount, Certain: certain})
}

func (l *forecastLine) about(asset *row.Asset) {
	if asset != nil {
		l.AssetID, l.AssetName, l.assetIDs = &asset.ID, &asset.Name, []string{asset.ID}
	}
}

// compared is the line as the search for duplicates sees it. The name of the device says nothing when both lines are about
// it: that they are is compared by its id.
func (l *forecastLine) compared() forecast.Line {
	out := forecast.Line{Source: l.Source, Area: l.Area, Words: l.words, Payees: l.payees, AssetIDs: l.assetIDs, Currency: l.Currency,
		Once: l.once, Apart: or(l.Choice, "") == contract.CostForecastChoiceInclude}
	if l.AssetName != nil {
		names := forecast.Words(*l.AssetName)
		out.Words = slices.DeleteFunc(slices.Clone(out.Words), func(w string) bool { return slices.Contains(names, w) })
	}
	for _, p := range l.Payments {
		out.TotalMinor += or(p.AmountMinor, 0)
		out.Payments = append(out.Payments, forecast.Payment{Date: p.Date, AmountMinor: or(p.AmountMinor, 0)})
	}
	if l.past {
		out.TotalMinor = or(l.AmountMinor, 0)
	}
	return out
}

type costForecast struct {
	c        *app.Ctx
	from, to string
	currency string
	assets   map[string]row.Asset
	groups   map[string]bool
	// history is the booked entries of the last two years, in the household's currency.
	history []row.CostEntry
	lines   []*forecastLine
}

func (f *costForecast) add(l *forecastLine) { f.lines = append(f.lines, l) }

func (f *costForecast) asset(id *string) *row.Asset {
	if id == nil {
		return nil
	}
	a, ok := f.assets[*id]
	if !ok {
		return nil
	}
	return &a
}

// GetCostForecast is what the next 12 months will cost, worked out from everything the household has written down.
func GetCostForecast(c *app.Ctx) (out contract.CostForecast, err error) {
	household, err := GetHousehold(c)
	if err != nil {
		return out, err
	}
	f := &costForecast{c: c, from: c.Today, to: dates.AddDays(dates.AddMonths(c.Today, 12), -1), currency: household.Currency}
	assets, err := db.List[row.Asset](c.DB, "WHERE archived_at IS NULL ORDER BY lower(name), id")
	if err != nil {
		return out, err
	}
	f.assets = byID(assets, func(a row.Asset) string { return a.ID })
	if f.groups, err = groupBookIDs(c); err != nil {
		return out, err
	}
	if err := f.loadHistory(); err != nil {
		return out, err
	}
	for _, source := range []func() error{f.recurring, f.insurance, f.past, f.tasks} {
		if err := source(); err != nil {
			return out, err
		}
	}
	undated, err := f.replacements(assets)
	if err != nil {
		return out, err
	}
	choices, err := db.List[row.CostForecastChoice](c.DB, "")
	if err != nil {
		return out, err
	}
	for _, choice := range choices {
		for _, l := range f.lines {
			if l.Source == choice.Source && l.Ref == choice.Ref {
				l.Choice = &choice.Choice
			}
		}
	}
	f.settle()
	out = f.totals()
	out.AssetsWithoutDate = undated
	return out, nil
}

func (f *costForecast) loadHistory() error {
	entries, err := db.List[row.CostEntry](f.c.DB, "WHERE date >= ? AND date <= ? AND amount_minor > 0 AND counts_as_expense = 1 AND "+
		notInGroupBook("book_id")+" ORDER BY date, rowid", dates.AddDays(f.from, -forecastHistoryDays), f.from)
	for _, e := range entries {
		if amount := money.HouseholdAmount(e.AmountMinor, e.Currency, e.BaseAmountMinor, e.BaseCurrency, f.currency); amount != nil {
			e.AmountMinor, e.Currency = *amount, f.currency
			f.history = append(f.history, e)
		}
	}
	return err
}

func (f *costForecast) recurring() error {
	rows, err := db.List[row.CostRecurrence](f.c.DB, "WHERE active = 1 AND next_date IS NOT NULL ORDER BY next_date, id")
	if err != nil {
		return err
	}
	for _, r := range rows {
		amount, err := f.householdPart(r)
		if err != nil {
			return err
		}
		if amount == 0 {
			continue
		}
		l := &forecastLine{CostForecastItem: contract.CostForecastItem{Source: contract.CostForecastSourceRecurring, Ref: r.ID, Title: r.Title,
			Payee: r.Payee, Area: costArea(r.Category), Category: &r.Category, Basis: contract.CostForecastBaseFixed, Currency: r.Currency,
			AmountMinor: &amount},
			words: forecast.Words(r.Title + " " + or(r.Payee, "")), payees: forecast.Words(or(r.Payee, r.Title))}
		if !r.CountsAsExpense {
			l.State = contract.CostForecastStateNotExpense
		}
		l.about(f.asset(r.AssetID))
		rule := costRule(r)
		// One that could not be booked on its day is still to come.
		for date := r.NextDate; date != nil && *date <= f.to; date = rule.NextAfter(*date) {
			l.pay(max(*date, f.from), &amount, true)
		}
		f.add(l)
	}
	return nil
}

// householdPart is what the members bear of a recurring cost: all of it, but in a group book not what the others pay.
func (f *costForecast) householdPart(r row.CostRecurrence) (int64, error) {
	if !f.groups[r.BookID] {
		return r.AmountMinor, nil
	}
	template, err := costTemplate(f.c, r, *r.NextDate, []string{})
	if err != nil {
		return 0, err
	}
	prepared, err := prepareCost(f.c, template, r.Deductible)
	if err != nil {
		// It cannot be booked as it is, which its own page says too.
		logs.Error("costs.forecast_split_failed", err, "recurrenceId", r.ID)
		return r.AmountMinor, nil
	}
	return money.HouseholdSpend(money.Entry{AmountMinor: r.AmountMinor, SplitMode: prepared.splitMode}, prepared.shares, true), nil
}

func policyWords(p policyRecord) []string {
	kind := "insurance_type_" + p.Type
	return forecast.Words(strings.Join([]string{p.Title, or(p.InsurerName, ""), i18n.T("de", kind), i18n.T("en", kind)}, " "))
}

func (f *costForecast) insurance() error {
	policies, err := queryPolicies(f.c, "WHERE p.archived_at IS NULL AND p.premium_minor > 0 ORDER BY lower(p.title), p.id")
	if err != nil {
		return err
	}
	covered, err := db.List[row.InsurancePolicyAsset](f.c.DB, "ORDER BY asset_id")
	if err != nil {
		return err
	}
	for _, p := range policies {
		l := &forecastLine{CostForecastItem: contract.CostForecastItem{Source: contract.CostForecastSourceInsurance, Ref: p.ID, Title: p.Title,
			Payee: p.InsurerName, Area: contract.CostForecastAreaInsurance, Category: ptr(contract.CostCategoryInsurance),
			Basis: contract.CostForecastBaseFixed, Currency: p.Currency, AmountMinor: &p.PremiumMinor},
			words: policyWords(p), payees: forecast.Words(or(p.InsurerName, p.Title))}
		for _, a := range covered {
			if a.PolicyID == p.ID {
				l.assetIDs = append(l.assetIDs, a.AssetID)
			}
		}
		if len(l.assetIDs) == 1 {
			l.about(f.asset(&l.assetIDs[0]))
		}
		months := int(12 / premiumsPerYear[p.PremiumPeriod])
		for _, date := range forecast.Dates(p.StartDate, months, false, f.from, f.to) {
			// The premium for a term is known, the one after it is a guess.
			certain := p.EndDate == nil || date <= *p.EndDate
			if !certain && p.Renewal == contract.InsuranceRenewalFixed {
				break
			}
			if !f.paidAhead(l, date, min(premiumEarlyDays, months*15)) {
				l.pay(date, &p.PremiumMinor, certain)
			}
		}
		if len(l.Payments) > 0 {
			f.add(l)
		}
	}
	return nil
}

// paidAhead says whether an entry booked in the days before is the premium due on that date.
func (f *costForecast) paidAhead(l *forecastLine, due string, days int) bool {
	premium := forecast.Line{Source: contract.CostForecastSourceInsurance, Area: l.Area, Words: l.words, AssetIDs: l.assetIDs,
		Currency: l.Currency, TotalMinor: *l.AmountMinor}
	return slices.ContainsFunc(f.history, func(e row.CostEntry) bool {
		return e.Category == contract.CostCategoryInsurance && e.Date >= dates.AddDays(due, -days) && forecast.Same(forecast.Line{
			Source: contract.CostForecastSourceHistory, Area: l.Area, Words: forecast.Words(e.Title + " " + or(e.Payee, "")),
			AssetIDs: idList(e.AssetID), Currency: e.Currency, TotalMinor: e.AmountMinor}, premium)
	})
}

func idList(id *string) []string {
	if id == nil {
		return nil
	}
	return []string{*id}
}

// past finds the payments that repeat in the booked entries and are written down nowhere else, such as those to the
// community of owners. Entries that say the same about payee and title are looked at first, then the rest by payee.
func (f *costForecast) past() error {
	fills, err := db.Query[string](f.c.DB, "SELECT cost_entry_id FROM fuel_logs WHERE cost_entry_id IS NOT NULL")
	if err != nil {
		return err
	}
	left := slices.DeleteFunc(slices.Clone(f.history), func(e row.CostEntry) bool {
		return e.RecurrenceID != nil || e.Source == contract.CostSourceRecurring || e.ServiceLogID != nil || e.DefectID != nil ||
			slices.Contains(everydayCategories, e.Category) || slices.Contains(fills, e.ID)
	})
	over, err := f.endedPolicies()
	if err != nil {
		return err
	}
	payee := func(e row.CostEntry) string { return forecast.PayeeKey(or(filled(e.Payee), e.Title)) }
	for _, name := range []func(row.CostEntry) string{
		func(e row.CostEntry) string { return payee(e) + "|" + forecast.PayeeKey(e.Title) }, payee,
	} {
		groups := map[string][]row.CostEntry{}
		var keys []string
		for _, e := range left {
			if payee(e) == "" {
				continue
			}
			key := e.BookID + "|" + e.Category + "|" + name(e)
			if groups[key] == nil {
				keys = append(keys, key)
			}
			groups[key] = append(groups[key], e)
		}
		for _, key := range keys {
			entries := groups[key]
			rhythm := forecast.FindRhythm(mapSlice(entries, func(e row.CostEntry) forecast.Booked {
				return forecast.Booked{EntryID: e.ID, Date: e.Date, AmountMinor: e.AmountMinor}
			}), f.from)
			if rhythm == nil {
				continue
			}
			left = slices.DeleteFunc(left, func(e row.CostEntry) bool {
				return slices.ContainsFunc(entries, func(g row.CostEntry) bool { return g.ID == e.ID })
			})
			sum := sha256.Sum256([]byte(key))
			l := f.pastLine(entries[slices.IndexFunc(entries, func(e row.CostEntry) bool { return e.ID == rhythm.Last.EntryID })], *rhythm)
			l.Ref = hex.EncodeToString(sum[:8])
			line := l.compared()
			if len(l.Payments) > 0 && !slices.ContainsFunc(over, func(p forecast.Line) bool { return forecast.Same(p, line) }) {
				f.add(l)
			}
		}
	}
	return nil
}

func (f *costForecast) pastLine(newest row.CostEntry, rhythm forecast.Rhythm) *forecastLine {
	l := &forecastLine{CostForecastItem: contract.CostForecastItem{Source: contract.CostForecastSourceHistory, Title: newest.Title, Payee: newest.Payee,
		Area: costArea(newest.Category), Category: &newest.Category, Basis: contract.CostForecastBasePastPayments, BasedOn: &rhythm.BasedOn,
		Currency: f.currency, AmountMinor: &rhythm.AmountMinor, EntryID: &newest.ID},
		words: forecast.Words(newest.Title + " " + or(newest.Payee, "")), payees: forecast.Words(or(newest.Payee, newest.Title))}
	l.about(f.asset(newest.AssetID))
	for _, date := range forecast.Dates(rhythm.Last.Date, rhythm.Months, true, f.from, f.to) {
		l.pay(date, &rhythm.AmountMinor, false)
	}
	return l
}

// endedPolicies: what was paid for a policy that is over does not come again.
func (f *costForecast) endedPolicies() ([]forecast.Line, error) {
	policies, err := queryPolicies(f.c, "WHERE p.premium_minor > 0 AND (p.archived_at IS NOT NULL OR (p.renewal = ? AND p.end_date < ?))",
		contract.InsuranceRenewalFixed, f.from)
	return mapSlice(policies, func(p policyRecord) forecast.Line {
		return forecast.Line{Source: contract.CostForecastSourceInsurance, Area: contract.CostForecastAreaInsurance, Words: policyWords(p),
			Currency: p.Currency, TotalMinor: p.PremiumMinor * premiumsPerYear[p.PremiumPeriod]}
	}), err
}

// tasks are the bills to pay and everything else to do that costs something.
func (f *costForecast) tasks() error {
	tasks, err := db.List[row.Task](f.c.DB, "WHERE archived_at IS NULL ORDER BY created_at, id")
	if err != nil {
		return err
	}
	triggers := make([]contract.Trigger, len(tasks))
	for i, t := range tasks {
		if triggers[i], err = storedTrigger(t); err != nil {
			return err
		}
	}
	e, err := prepareEvaluation(f.c, mapSlice(tasks, func(t row.Task) string { return t.ID }), triggers)
	if err != nil {
		return err
	}
	spent, err := f.pastTaskCosts()
	if err != nil {
		return err
	}
	days := make([][]string, len(tasks))
	for i, t := range tasks {
		days[i] = engine.Project(e.input(f.c, t, triggers[i]), f.to)
	}
	bought, err := f.partsToBuy(tasks, days)
	if err != nil {
		return err
	}
	for i, t := range tasks {
		if len(days[i]) == 0 {
			continue
		}
		bill := triggers[i].Type == billTriggerType
		l := &forecastLine{CostForecastItem: contract.CostForecastItem{Source: contract.CostForecastSourceTask, Ref: t.ID, Title: t.Title,
			Area: contract.CostForecastAreaMaintenance, Currency: f.currency}, words: forecast.Words(t.Title), payees: forecast.Words(t.Title),
			once: triggers[i].Type == "one_off"}
		switch {
		case bill:
			l.Source, l.Area = contract.CostForecastSourceBill, contract.CostForecastAreaBills
		case t.Category == contract.TaskCategoryPayment:
			l.Area = contract.CostForecastAreaRegular
		}
		l.about(f.asset(t.AssetID))

		past := spent[t.ID]
		switch {
		case t.ExpectedCostMinor != nil:
			l.Basis, l.AmountMinor, l.Currency = contract.CostForecastBaseExpected, t.ExpectedCostMinor, or(t.ExpectedCostCurrency, f.currency)
			if bill {
				l.Basis = contract.CostForecastBaseFixed
			}
		case len(past) > 0:
			sum, n := int64(0), int64(len(past))
			for _, cost := range past {
				sum += cost
			}
			l.Basis, l.AmountMinor, l.BasedOn = contract.CostForecastBasePastCosts, ptr((sum+n/2)/n), &n
		case len(bought[t.ID]) > 0:
			l.Basis = contract.CostForecastBaseParts
			for _, p := range bought[t.ID] {
				l.pay(p.Date, &p.AmountMinor, false)
				l.AmountMinor = &p.AmountMinor
			}
		}
		if or(l.AmountMinor, 0) == 0 {
			continue
		}
		if l.Payments == nil {
			for _, date := range days[i] {
				l.pay(date, l.AmountMinor, bill)
			}
		}
		f.add(l)
	}
	return nil
}

// pastTaskCosts is what the last times each task was done cost, newest first: what was booked for the service log entry of
// the completion, or else the cost noted in it.
func (f *costForecast) pastTaskCosts() (map[string][]int64, error) {
	type done struct {
		TaskID, LogID string
		Noted         *int64
		Currency      *string
		Booked, Count int64
	}
	rows, err := db.Query[done](f.c.DB, "SELECT c.task_id, s.id, s.cost_minor, s.currency, "+costsOfSQL("service_log_id", "s.id")+
		" FROM service_log s JOIN task_completions c ON c.id = s.completion_id WHERE c.revoked_at IS NULL ORDER BY s.date DESC, s.rowid DESC")
	if err != nil {
		return nil, err
	}
	groupCosts, err := groupBookCostsOf(f.c, "service_log_id", mapSlice(rows, func(r done) string { return r.LogID }))
	if err != nil {
		return nil, err
	}
	out := map[string][]int64{}
	for _, r := range rows {
		cost := r.Booked + groupCosts[r.LogID]
		if r.Count == 0 && r.Noted != nil && or(r.Currency, f.currency) == f.currency {
			cost = *r.Noted
		}
		if cost > 0 && len(out[r.TaskID]) < forecastPastCosts {
			out[r.TaskID] = append(out[r.TaskID], cost)
		}
	}
	return out, nil
}

// partsToBuy goes through everything to be done by date and takes the parts it needs from the stock: what the stock does
// not have any more has to be bought for that date.
func (f *costForecast) partsToBuy(tasks []row.Task, days [][]string) (map[string][]forecast.Payment, error) {
	links, err := db.List[row.TaskPart](f.c.DB, "ORDER BY created_at, id")
	if err != nil {
		return nil, err
	}
	stored, err := db.List[row.Part](f.c.DB, "WHERE archived_at IS NULL")
	if err != nil {
		return nil, err
	}
	parts := byID(stored, func(p row.Part) string { return p.ID })
	type need struct {
		date, taskID string
		link         row.TaskPart
	}
	var needs []need
	for i, t := range tasks {
		for _, link := range links {
			if link.TaskID == t.ID {
				for _, date := range days[i] {
					needs = append(needs, need{date, t.ID, link})
				}
			}
		}
	}
	slices.SortStableFunc(needs, func(a, b need) int { return strings.Compare(a.date, b.date) })
	out := map[string][]forecast.Payment{}
	for _, n := range needs {
		p, ok := parts[n.link.PartID]
		if !ok {
			continue
		}
		stock := p.StockCount + p.OrderedQty
		missing := max(0, n.link.Qty-stock)
		p.StockCount, p.OrderedQty = max(0, stock-n.link.Qty), 0
		parts[p.ID] = p
		cost := missing * or(p.UnitPriceMinor, 0)
		if cost == 0 || p.Currency != f.currency {
			continue
		}
		if list := out[n.taskID]; len(list) > 0 && list[len(list)-1].Date == n.date {
			list[len(list)-1].AmountMinor += cost
		} else {
			out[n.taskID] = append(list, forecast.Payment{Date: n.date, AmountMinor: cost})
		}
	}
	return out, nil
}

// usualLife is how long such a device lasts, nil when nobody can say. Nobody replaces a car or a plant after so many years.
func usualLife(a row.Asset) *int64 {
	if a.Kind == kindVehicle || a.Kind == contract.AssetKindPlant {
		return nil
	}
	if years := forecast.UsualLife(a.Name, or(a.Category, "")); years > 0 {
		return &years
	}
	return nil
}

// replacements are the devices that reach the end of their expected life, and the names of those nobody knows the age of.
func (f *costForecast) replacements(assets []row.Asset) ([]contract.CostForecastAssetsWithoutDate, error) {
	undated := []contract.CostForecastAssetsWithoutDate{}
	bought, err := db.List[row.CostEntry](f.c.DB, "WHERE asset_id IS NOT NULL AND category = ? AND amount_minor > 0 AND "+
		notInGroupBook("book_id"), contract.CostCategoryPurchase)
	if err != nil {
		return nil, err
	}
	paid := map[string]int64{}
	for _, e := range bought {
		if amount := money.HouseholdAmount(e.AmountMinor, e.Currency, e.BaseAmountMinor, e.BaseCurrency, f.currency); amount != nil {
			paid[*e.AssetID] = max(paid[*e.AssetID], *amount)
		}
	}
	for _, a := range assets {
		years := or(cmp.Or(a.ExpectedLifeYears, usualLife(a)), 0)
		if years == 0 {
			continue
		}
		since := cmp.Or(filled(a.InstalledDate), filled(a.PurchaseDate))
		if since == nil {
			undated = append(undated, contract.CostForecastAssetsWithoutDate{ID: a.ID, Name: a.Name})
			continue
		}
		until := dates.AddYears(*since, int(years))
		// Within the warranty a broken one is not replaced at the household's cost.
		if warranty := max(or(a.WarrantyUntil, ""), or(a.WarrantyExtendedUntil, "")); warranty >= until {
			until = dates.AddDays(warranty, 1)
		}
		if until > f.to {
			continue
		}
		l := &forecastLine{CostForecastItem: contract.CostForecastItem{Source: contract.CostForecastSourceReplacement, Ref: a.ID, Title: a.Name,
			Area: contract.CostForecastAreaReplacement, Basis: contract.CostForecastBaseUnknown, Currency: f.currency,
			Life: &contract.CostForecastLife{Since: *since, Years: years, Entered: a.ExpectedLifeYears != nil, Until: until}}, past: until < f.from}
		l.about(&a)
		switch {
		case a.ReplacementCostMinor != nil:
			l.Basis, l.AmountMinor, l.Currency = contract.CostForecastBaseExpected, a.ReplacementCostMinor, or(a.ReplacementCostCurrency, f.currency)
		case paid[a.ID] > 0:
			l.Basis, l.AmountMinor = contract.CostForecastBasePurchasePrice, ptr(paid[a.ID])
		}
		if !l.past {
			l.pay(until, l.AmountMinor, false)
		}
		f.add(l)
	}
	return undated, nil
}

// settle says of every line whether it counts.
func (f *costForecast) settle() {
	f.settleDuplicates()
	f.settleBills()
	for _, l := range f.lines {
		switch {
		case or(l.Choice, "") == contract.CostForecastChoiceExclude:
			l.State, l.DuplicateOf = contract.CostForecastStateExcluded, nil
		case l.State != "":
		case l.past:
			l.State = contract.CostForecastStatePossible
		case l.AmountMinor == nil:
			l.State = contract.CostForecastStateNoAmount
		case l.Currency != f.currency:
			l.State = contract.CostForecastStateOtherCurrency
		default:
			l.State = contract.CostForecastStateCounted
		}
	}
}

func (l *forecastLine) duplicates(kept *forecastLine) {
	l.State = contract.CostForecastStateDuplicate
	l.DuplicateOf = &contract.CostForecastItemDuplicateOf{Source: kept.Source, Ref: kept.Ref, Title: kept.Title}
}

func (f *costForecast) settleDuplicates() {
	var lines []*forecastLine
	for _, l := range f.lines {
		if l.Source != contract.CostForecastSourceBill {
			lines = append(lines, l)
		}
	}
	dup := forecast.Duplicates(mapSlice(lines, func(l *forecastLine) forecast.Line { return l.compared() }))
	for i, kept := range dup {
		if lines[i].State == "" {
			lines[i].duplicates(lines[kept])
		}
	}
}

// settleBills: a bill that is the next payment of another line says what that payment really is.
func (f *costForecast) settleBills() {
	type at struct{ line, payment int }
	used := map[at]bool{}
	for _, bill := range f.lines {
		if bill.Source != contract.CostForecastSourceBill || bill.Choice != nil {
			continue
		}
		var lines []*forecastLine
		for _, l := range f.lines {
			if l.Source != contract.CostForecastSourceBill && l.State == "" && or(l.Choice, "") != contract.CostForecastChoiceExclude {
				lines = append(lines, l)
			}
		}
		line, payment, ok := forecast.BillOf(bill.compared(), mapSlice(lines, func(l *forecastLine) forecast.Line { return l.compared() }),
			func(line, payment int) bool { return used[at{line, payment}] })
		if !ok {
			continue
		}
		used[at{line, payment}] = true
		lines[line].Payments[payment] = contract.CostForecastPayment{Date: bill.Payments[0].Date, AmountMinor: bill.AmountMinor, Certain: true}
		bill.duplicates(lines[line])
	}
}

func (f *costForecast) totals() contract.CostForecast {
	out := contract.CostForecast{From: f.from, To: f.to, Currency: f.currency, Months: []contract.CostForecastMonth{},
		Areas: []contract.CostForecastArea{}, Items: []contract.CostForecastItem{}}
	for day := f.from; day <= f.to; day = dates.AddDays(dates.MonthEnd(day), 1) {
		out.Months = append(out.Months, contract.CostForecastMonth{Month: day[:7], From: day, To: min(dates.MonthEnd(day), f.to)})
	}
	areas := map[string]*contract.CostForecastArea{}
	for _, l := range f.lines {
		slices.SortStableFunc(l.Payments, func(a, b contract.CostForecastPayment) int { return strings.Compare(a.Date, b.Date) })
		if l.Payments == nil {
			l.Payments = []contract.CostForecastPayment{}
		}
		for _, p := range l.Payments {
			amount := or(p.AmountMinor, 0)
			l.TotalMinor += amount
			if l.State != contract.CostForecastStateCounted {
				continue
			}
			month := &out.Months[slices.IndexFunc(out.Months, func(m contract.CostForecastMonth) bool { return p.Date <= m.To })]
			area := areas[l.Area]
			if area == nil {
				area = &contract.CostForecastArea{Area: l.Area}
				areas[l.Area] = area
			}
			if p.Certain {
				out.CertainMinor, month.CertainMinor, area.CertainMinor = out.CertainMinor+amount, month.CertainMinor+amount, area.CertainMinor+amount
			} else {
				out.EstimatedMinor, month.EstimatedMinor, area.EstimatedMinor = out.EstimatedMinor+amount, month.EstimatedMinor+amount, area.EstimatedMinor+amount
			}
		}
		if l.State == contract.CostForecastStatePossible && l.Currency == f.currency {
			out.PossibleMinor += or(l.AmountMinor, 0)
		}
	}
	for _, name := range contract.CostForecastAreas {
		if area := areas[name]; area != nil {
			out.Areas = append(out.Areas, *area)
		}
	}
	first := func(l *forecastLine) string {
		if len(l.Payments) == 0 {
			return "9999-12-31"
		}
		return l.Payments[0].Date
	}
	slices.SortStableFunc(f.lines, func(a, b *forecastLine) int {
		return cmp.Or(strings.Compare(first(a), first(b)), cmp.Compare(b.TotalMinor, a.TotalMinor), strings.Compare(a.Title, b.Title), strings.Compare(a.Ref, b.Ref))
	})
	for _, l := range f.lines {
		out.Items = append(out.Items, l.CostForecastItem)
	}
	return out
}

// SetCostForecastChoice keeps what the household decided about a line. The line itself is not looked for: it comes and goes
// with what the forecast is made from.
func SetCostForecastChoice(c *app.Ctx, in contract.SetCostForecastChoiceRequest) (contract.CostForecastDecision, error) {
	out := contract.CostForecastDecision{Source: in.Source, Ref: in.Ref, Choice: in.Choice}
	err := c.Tx(func() error {
		if _, err := db.Delete[row.CostForecastChoice](c.DB, "WHERE source = ? AND ref = ?", in.Source, in.Ref); err != nil || in.Choice == nil {
			return err
		}
		_, err := db.Insert[row.CostForecastChoice](c.DB, db.Set{"source": in.Source, "ref": in.Ref, "choice": *in.Choice})
		return err
	})
	return out, err
}
