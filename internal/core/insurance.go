package core

import (
	"cmp"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/collate"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	insuranceSource = "insurance"
	// The reminder task is due on the real deadline: it turns "due soon" this many days before, and its preparation
	// "compare and prepare" becomes relevant this many days before.
	insuranceDueSoonDays  = 14
	insurancePrepLeadDays = 30
)

var premiumsPerYear = map[string]int64{
	contract.InsurancePremiumPeriodMonthly:    12,
	contract.InsurancePremiumPeriodQuarterly:  4,
	contract.InsurancePremiumPeriodSemiannual: 2,
	contract.InsurancePremiumPeriodAnnual:     1,
}

// cancellationDeadline is the last day on which a cancellation still ends the contract at its end date: the end date
// minus the notice period, clamped to the end of a shorter month. An end date at the end of its month stays at the end
// of the month (30 June and 3 months give 31 March). Only a policy that renews by itself has one, and only with both.
func cancellationDeadline(p row.InsurancePolicy) *string {
	if p.Renewal != contract.InsuranceRenewalAuto || p.EndDate == nil || p.CancellationNoticeMonths == nil ||
		!dates.IsSupported(*p.EndDate) {
		return nil
	}
	earlier := dates.AddMonths(*p.EndDate, -int(*p.CancellationNoticeMonths))
	if *p.EndDate == dates.MonthEnd(*p.EndDate) {
		earlier = dates.MonthEnd(earlier)
	}
	return &earlier
}

type policyRecord struct {
	row.InsurancePolicy
	InsurerName, ReminderTaskID *string
	CommentCount                int64
}

func queryPolicies(c *app.Ctx, rest string, args ...any) ([]policyRecord, error) {
	return db.Query[policyRecord](c.DB, "SELECT "+row.InsurancePolicyTable.Cols("p")+`, k.name,
		(SELECT id FROM tasks WHERE tasks.external_source = '`+insuranceSource+`' AND tasks.external_ref = p.id
			AND tasks.archived_at IS NULL), `+commentCount(contract.CommentEntityTypeInsurancePolicy, "p.id")+`
		FROM insurance_policies p LEFT JOIN contacts k ON k.id = p.insurer_contact_id `+rest, args...)
}

// wirePolicies adds what each covers, by asset name.
func wirePolicies(c *app.Ctx, records []policyRecord) ([]contract.InsurancePolicy, error) {
	ids := mapSlice(records, func(r policyRecord) string { return r.ID })
	type covered struct {
		PolicyID, ID, Name, Kind string
	}
	rows, err := db.Query[covered](c.DB, `SELECT pa.policy_id, a.id, a.name, a.kind FROM insurance_policy_assets pa
		JOIN assets a ON a.id = pa.asset_id WHERE pa.policy_id IN (?) ORDER BY lower(a.name), a.id`, db.In(ids))
	if err != nil {
		return nil, err
	}
	assets := map[string][]contract.InsurancePolicyAsset{}
	for _, r := range rows {
		assets[r.PolicyID] = append(assets[r.PolicyID], contract.InsurancePolicyAsset{ID: r.ID, Name: r.Name, Kind: r.Kind})
	}
	return mapSlice(records, func(r policyRecord) contract.InsurancePolicy {
		p := wire[contract.InsurancePolicy](r, "AnnualPremiumMinor", "CancellationDeadline", "Assets", "NotesHTML")
		p.AnnualPremiumMinor = r.PremiumMinor * premiumsPerYear[r.PremiumPeriod]
		p.CancellationDeadline = cancellationDeadline(r.InsurancePolicy)
		if p.Assets = assets[r.ID]; p.Assets == nil {
			p.Assets = []contract.InsurancePolicyAsset{}
		}
		return p
	}), nil
}

func getPolicy(c *app.Ctx, id string) (contract.InsurancePolicy, error) {
	found, err := queryPolicies(c, "WHERE p.id = ?", id)
	if err != nil || len(found) == 0 {
		return contract.InsurancePolicy{}, orNotFound(err, "Insurance policy")
	}
	out, err := wirePolicies(c, found)
	if err != nil {
		return contract.InsurancePolicy{}, err
	}
	return out[0], nil
}

func GetInsurancePolicy(c *app.Ctx, id string) (contract.InsurancePolicy, error) {
	return withPolicyHTML(getPolicy(c, id))
}

// ListInsurancePolicies: the policies whose cancellation deadline comes first, then by title; those without one last.
func ListInsurancePolicies(c *app.Ctx, q contract.ListInsurancePoliciesQuery) (contract.Page[contract.InsurancePolicy], error) {
	var none contract.Page[contract.InsurancePolicy]
	var f db.Filter
	if or(q.Archived, false) {
		f.Add("p.archived_at IS NOT NULL")
	} else {
		f.Add("p.archived_at IS NULL")
	}
	if s := filled(q.Type); s != nil {
		f.Add("p.type = ?", *s)
	}
	if s := filled(q.AssetID); s != nil {
		f.Add("p.id IN (SELECT policy_id FROM insurance_policy_assets WHERE asset_id = ?)", *s)
	}
	if s := filled(q.Q); s != nil {
		pattern := likePattern(*s)
		f.Add(`lower(p.title) LIKE ? ESCAPE '\' OR lower(p.policy_number) LIKE ? ESCAPE '\' OR lower(k.name) LIKE ? ESCAPE '\'`,
			pattern, pattern, pattern)
	}
	found, err := queryPolicies(c, f.Where(), f.Args...)
	if err != nil {
		return none, err
	}
	slices.SortFunc(found, func(a, b policyRecord) int {
		return cmp.Or(
			cmp.Compare(or(cancellationDeadline(a.InsurancePolicy), "9999-12-31"), or(cancellationDeadline(b.InsurancePolicy), "9999-12-31")),
			collate.Compare(a.Title, b.Title), cmp.Compare(a.ID, b.ID))
	})
	page, err := app.Paginate(found, q.Cursor, q.Limit)
	if err != nil {
		return none, err
	}
	items, err := wirePolicies(c, page.Items)
	return contract.Page[contract.InsurancePolicy]{Items: items, NextCursor: page.NextCursor}, err
}

// ListAssetInsurancePolicies: the policies that cover one asset.
func ListAssetInsurancePolicies(c *app.Ctx, assetID string, q contract.AssetInsurancePoliciesQuery) (contract.Page[contract.InsurancePolicy], error) {
	if err := assertExists[row.Asset](c, assetID, "Asset"); err != nil {
		return contract.Page[contract.InsurancePolicy]{}, err
	}
	return ListInsurancePolicies(c, contract.ListInsurancePoliciesQuery{
		Cursor: q.Cursor, Limit: q.Limit, Archived: q.Archived, AssetID: &assetID,
	})
}

func referPolicy(c *app.Ctx, insurerContactID *string, assetIDs []string) error {
	if err := refer[row.Contact](c, insurerContactID, "insurerContactId", "Contact does not exist"); err != nil {
		return err
	}
	if len(assetIDs) == 0 {
		return nil
	}
	ids := distinct(assetIDs)
	found, err := db.Count[row.Asset](c.DB, "WHERE id IN (?)", db.In(ids))
	if err == nil && found < int64(len(ids)) {
		err = app.InvalidField("assetIds", "Asset does not exist")
	}
	return err
}

func replacePolicyAssets(c *app.Ctx, policyID string, assetIDs []string) error {
	if _, err := db.Delete[row.InsurancePolicyAsset](c.DB, "WHERE policy_id = ?", policyID); err != nil {
		return err
	}
	for _, assetID := range distinct(assetIDs) {
		if _, err := db.Insert[row.InsurancePolicyAsset](c.DB, db.Set{"policy_id": policyID, "asset_id": assetID}); err != nil {
			return err
		}
	}
	return nil
}

// savedPolicy brings the reminder task in step with the policy and answers the policy as it then is.
func savedPolicy(c *app.Ctx, id string) (contract.InsurancePolicy, error) {
	err := c.Tx(func() error {
		p, err := getPolicy(c, id)
		if err != nil {
			return err
		}
		return syncInsuranceReminder(c, p)
	})
	if err != nil {
		return contract.InsurancePolicy{}, err
	}
	return getPolicy(c, id)
}

// withPolicyHTML adds the HTML of the notes to the answer for one policy.
func withPolicyHTML(p contract.InsurancePolicy, err error) (contract.InsurancePolicy, error) {
	if err == nil {
		p.NotesHTML = noteHTML(p.Notes)
	}
	return p, err
}

func CreateInsurancePolicy(c *app.Ctx, in contract.CreateInsurancePolicyRequest) (contract.InsurancePolicy, error) {
	return withPolicyHTML(createPolicy(c, in))
}

func createPolicy(c *app.Ctx, in contract.CreateInsurancePolicyRequest) (contract.InsurancePolicy, error) {
	var id string
	err := c.Tx(func() error {
		if err := referPolicy(c, in.InsurerContactID.V, in.AssetIDs); err != nil {
			return err
		}
		set := db.From(in, "assetIds", "currency")
		if in.Currency == nil {
			household, err := GetHousehold(c)
			if err != nil {
				return err
			}
			set["currency"] = household.Currency
		} else {
			set["currency"] = *in.Currency
		}
		inserted, err := db.Insert[row.InsurancePolicy](c.DB, set)
		if err != nil {
			return err
		}
		id = inserted.ID
		return replacePolicyAssets(c, id, in.AssetIDs)
	})
	if err != nil {
		return contract.InsurancePolicy{}, err
	}
	return savedPolicy(c, id)
}

func UpdateInsurancePolicy(c *app.Ctx, id string, patch contract.UpdateInsurancePolicyRequest) (contract.InsurancePolicy, error) {
	return withPolicyHTML(updatePolicy(c, id, patch))
}

func updatePolicy(c *app.Ctx, id string, patch contract.UpdateInsurancePolicyRequest) (contract.InsurancePolicy, error) {
	err := c.Tx(func() error {
		current, err := getPolicy(c, id)
		if err != nil {
			return err
		}
		if err := referPolicy(c, patch.InsurerContactID.V, patch.AssetIDs); err != nil {
			return err
		}
		if end := patch.EndDate.Or(current.EndDate); end != nil && *end < or(patch.StartDate, current.StartDate) {
			return app.InvalidField("endDate", "The end date must not be before the start date.")
		}
		set := db.From(patch, "assetIds", "archived")
		// Also set when only the covered assets change, which touches no column of the row.
		set["updated_at"] = c.Instant()
		if patch.Archived != nil {
			set["archived_at"] = archivedAt(c, *patch.Archived, current.ArchivedAt)
		}
		if _, err := db.Update[row.InsurancePolicy](c.DB, set, "WHERE id = ?", id); err != nil {
			return err
		}
		if patch.AssetIDs != nil {
			return replacePolicyAssets(c, id, patch.AssetIDs)
		}
		return nil
	})
	if err != nil {
		return contract.InsurancePolicy{}, err
	}
	return savedPolicy(c, id)
}

// DeleteInsurancePolicy removes the policy with its reminder tasks (the finished ones too), comments, document links
// and attachments.
func DeleteInsurancePolicy(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		if err := assertExists[row.InsurancePolicy](c, id, "Insurance policy"); err != nil {
			return err
		}
		reminders, err := db.Query[string](c.DB,
			"SELECT id FROM tasks WHERE external_source = ? AND (external_ref = ? OR external_ref LIKE ?)",
			insuranceSource, id, id+"@%")
		if err != nil {
			return err
		}
		for _, taskID := range reminders {
			if err := DeleteTask(c, taskID); err != nil {
				return err
			}
		}
		if err := deleteByID[row.InsurancePolicy](c, id, "Insurance policy"); err != nil {
			return err
		}
		return removeOwnedAttachments(c, contract.AttachmentOwnerTypeInsurancePolicy, id)
	})
}

// syncInsuranceReminder keeps one reminder task per policy in step with it: a one-off task on the cancellation deadline
// with a preparation a month ahead. It exists while the policy is active and its deadline is today or later; it is
// archived when the policy is archived or the deadline goes away or moves into the past, and comes back with them. A
// reminder nobody has dealt with stays (overdue) when its deadline passes, as long as it is the one it was made for.
//
// A one-off task stays done once it was completed, so when the deadline moves (the contract was renewed) a finished task
// is archived with its history and the policy gets a new one.
func syncInsuranceReminder(c *app.Ctx, p contract.InsurancePolicy) error {
	var deadline, wanted *string
	if p.ArchivedAt == nil {
		deadline = p.CancellationDeadline
	}
	if deadline != nil && *deadline >= c.Today {
		wanted = deadline
	}

	existing, err := db.QueryOne[string](c.DB, "SELECT id FROM tasks WHERE external_source = ? AND external_ref = ?",
		insuranceSource, p.ID)
	if err != nil {
		return err
	}
	var current *contract.Task
	if existing != nil {
		task, err := GetTask(c, *existing)
		if err != nil {
			return err
		}
		current = &task
	}
	settled := func() (bool, error) {
		n, err := db.Count[row.TaskCompletion](c.DB, "WHERE task_id = ? AND revoked_at IS NULL", current.ID)
		return n > 0, err
	}
	archive := func() error {
		_, err := UpdateTask(c, current.ID, contract.UpdateTaskRequest{Archived: ptr(true)})
		return err
	}

	if wanted == nil {
		if current == nil || current.ArchivedAt != nil {
			return nil
		}
		// An edit that does not touch the deadline must not hide an overdue reminder.
		if deadline != nil && current.Trigger.Type == "one_off" && same(current.Trigger.Date, deadline) {
			if done, err := settled(); err != nil || !done {
				return err
			}
		}
		return archive()
	}

	if current != nil && current.Trigger.Type == "one_off" && !same(current.Trigger.Date, wanted) {
		done, err := settled()
		if err != nil {
			return err
		}
		if done {
			// A finished reminder is kept under `<policy id>@<task id>` so the policy can have a new one.
			if _, err := db.Update[row.Task](c.DB, db.Set{"external_ref": p.ID + "@" + current.ID}, "WHERE id = ?", current.ID); err != nil {
				return err
			}
			if current.ArchivedAt == nil {
				if err := archive(); err != nil {
					return err
				}
			}
			current = nil
		}
	}

	title := p.Title
	if js.Len(title) > 160 {
		title = js.Cut(title, 159) + "…"
	}
	// Stored text, so in the base language of the app.
	title = i18n.T("de", "insurance_reminder_title", i18n.Args{"title": title})
	trigger := contract.Trigger{V: 1, Type: "one_off", Date: wanted}
	url := "/insurance/" + p.ID
	if current != nil {
		_, err := UpdateTask(c, current.ID, contract.UpdateTaskRequest{
			Title: &title, Trigger: &trigger, DueSoonDays: some(int64(insuranceDueSoonDays)), ExternalURL: some(url),
			Archived: ptr(false),
		})
		return err
	}
	task, err := CreateTask(c, contract.CreateTaskRequest{
		Title: title, Category: contract.TaskCategoryPayment, Priority: contract.TaskPriorityNormal, Trigger: trigger,
		AssignMode: contract.AssignModeNone, RotationOrder: []string{}, RotationStrategy: contract.RotationStrategyAlternate,
		NotifyMode: contract.NotifyModeAll, DueSoonDays: some(int64(insuranceDueSoonDays)), Source: contract.TaskSourceSystem,
		ExternalSource: some(insuranceSource), ExternalRef: some(p.ID), ExternalURL: some(url),
	}, nil)
	if err != nil {
		return err
	}
	_, err = createPreparation(c, task.ID, contract.CreatePreparationRequest{
		Title: i18n.T("de", "insurance_reminder_prep"), Kind: contract.PreparationKindGeneric,
		LeadDays: some(int64(insurancePrepLeadDays)), Qty: 1,
	})
	return err
}
