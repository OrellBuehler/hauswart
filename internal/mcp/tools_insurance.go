package mcp

import (
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func policyRow(p contract.InsurancePolicy) row {
	return row{
		{"id", p.ID},
		{"title", p.Title},
		{"type", p.Type},
		{"insurer", p.InsurerName},
		{"policyNumber", p.PolicyNumber},
		{"premiumMinor", p.PremiumMinor},
		{"premiumPeriod", p.PremiumPeriod},
		{"annualPremiumMinor", p.AnnualPremiumMinor},
		{"currency", p.Currency},
		{"deductibleMinor", p.DeductibleMinor},
		{"start", p.StartDate},
		{"end", p.EndDate},
		{"renewal", p.Renewal},
		{"noticeMonths", p.CancellationNoticeMonths},
		{"cancellationDeadline", p.CancellationDeadline},
		{"assets", rows(p.Assets, func(a contract.InsurancePolicyAsset) string { return a.Name })},
		{"archived", flag(p.ArchivedAt != nil)},
	}
}

var listInsurancePolicies = &tool{
	name:        "list_insurance_policies",
	title:       "List insurance policies",
	description: "The household's insurance policies (car liability and casco, contents, personal liability, building, legal, travel, health, life ...), soonest cancellation deadline first, those without one last. Amounts are minor units of the currency (cents/Rappen; 48000 = 480.00); annualPremiumMinor is the premium of a whole year whatever the payment period. cancellationDeadline is the last day to cancel a policy that renews by itself. Filter by asset (id or name, for what it covers), type, q (title, policy number, insurer) or archived: true. Read one in full with get_insurance_policy.",
	mode:        reading,
	input: fields{
		{"asset", text()},
		{"type", enum(contract.InsuranceTypes...).opt()},
		{"q", str().trim().opt()},
		{"archived", boolean().opt()},
		{"limit", integer().def(50)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Asset    string  `json:"asset"`
		Type     *string `json:"type"`
		Q        *string `json:"q"`
		Archived *bool   `json:"archived"`
		Limit    int64   `json:"limit"`
		Cursor   *string `json:"cursor"`
	}) (result, error) {
		q := query{"type": in.Type, "q": in.Q, "archived": in.Archived, "cursor": in.Cursor, "limit": in.Limit}
		covering := ""
		if in.Asset != "" {
			asset, err := s.resolveAsset(in.Asset)
			if err != nil {
				return result{}, err
			}
			q["assetId"], covering = asset.ID, " covering "+asset.Name
		}
		page, err := get(s, contract.OpInsurancePoliciesList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "insurance policy", "insurance policies") + covering + "." + moreHint(page.NextCursor),
			data:    row{{"policies", rows(page.Items, policyRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var getInsurancePolicy = &tool{
	name:        "get_insurance_policy",
	title:       "Get an insurance policy",
	description: "One insurance policy in full: insurer, policy number, premium and deductible, term, notice period and cancellation deadline, what it covers, the assistance phone number, notes and the names of attached files. policy is the id, the title or the policy number.",
	mode:        reading,
	input:       fields{{"policy", str().desc("Policy id, title or policy number")}},
	run: handle(func(s *session, in struct {
		Policy string `json:"policy"`
	}) (result, error) {
		policy, err := s.resolvePolicy(in.Policy)
		if err != nil {
			return result{}, err
		}
		attachments, err := s.attachmentRows("insurance_policy", policy.ID)
		if err != nil {
			return result{}, err
		}
		summary := policy.Title
		if name := or(policy.InsurerName, ""); name != "" {
			summary += " (" + name + ")"
		}
		switch {
		case or(policy.CancellationDeadline, "") != "":
			summary += ": cancel by " + *policy.CancellationDeadline
		case or(policy.EndDate, "") != "":
			summary += ": runs until " + *policy.EndDate
		default:
			summary += ": no end date"
		}
		return result{
			summary: summary + ".",
			data: policyRow(policy).with(
				entry{"assistancePhone", policy.AssistancePhone},
				entry{"showOnEmergency", flag(policy.ShowOnEmergency)},
				entry{"comments", count(policy.CommentCount)},
				entry{"notes", policy.Notes},
				entry{"attachments", attachments},
			),
		}, nil
	}),
}

var saveInsurancePolicy = &tool{
	name:        "save_insurance_policy",
	title:       "Create or change an insurance policy",
	description: "Without policy creates a policy (title, premiumMinor and startDate required); with policy (id, title or policy number) changes only the fields passed, null clears one. type as in list_insurance_policies; insurer is a contact (id or name); amounts are minor units; endDate is the last day of cover. renewal auto with endDate and cancellationNoticeMonths gives a cancellation deadline and a reminder task; after a renewal move endDate to the end of the next term. assets (ids or names) replaces what is covered. archived archives or restores.",
	mode:        creating,
	input: fields{
		{"policy", text()},
		{"title", text()},
		{"type", oneOf(contract.InsuranceTypes...).opt()},
		{"insurer", clearable()},
		{"policyNumber", clearable()},
		{"premiumMinor", integer().opt()},
		{"premiumPeriod", enum(contract.InsurancePremiumPeriods...).opt()},
		{"currency", text()},
		{"deductibleMinor", integer().orNull().opt()},
		{"startDate", date().opt()},
		{"endDate", date().orNull().opt()},
		{"renewal", enum(contract.InsuranceRenewals...).opt()},
		{"cancellationNoticeMonths", integer().orNull().opt()},
		{"assistancePhone", clearable()},
		{"showOnEmergency", boolean().opt()},
		{"notes", clearable().desc("Markdown")},
		{"assets", array(str()).opt()},
		{"archived", boolean().opt()},
	},
	run: handle(func(s *session, in struct {
		Policy                   string             `json:"policy,omitzero"`
		Title                    *string            `json:"title,omitzero"`
		Type                     *string            `json:"type,omitzero"`
		Insurer                  schema.Opt[string] `json:"insurer,omitzero"`
		PolicyNumber             schema.Opt[string] `json:"policyNumber,omitzero"`
		PremiumMinor             *int64             `json:"premiumMinor,omitzero"`
		PremiumPeriod            *string            `json:"premiumPeriod,omitzero"`
		Currency                 *string            `json:"currency,omitzero"`
		DeductibleMinor          schema.Opt[int64]  `json:"deductibleMinor,omitzero"`
		StartDate                *string            `json:"startDate,omitzero"`
		EndDate                  schema.Opt[string] `json:"endDate,omitzero"`
		Renewal                  *string            `json:"renewal,omitzero"`
		CancellationNoticeMonths schema.Opt[int64]  `json:"cancellationNoticeMonths,omitzero"`
		AssistancePhone          schema.Opt[string] `json:"assistancePhone,omitzero"`
		ShowOnEmergency          *bool              `json:"showOnEmergency,omitzero"`
		Notes                    schema.Opt[string] `json:"notes,omitzero"`
		Assets                   []string           `json:"assets,omitzero"`
		Archived                 *bool              `json:"archived,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "policy", "insurer", "assets", "archived")
		if err != nil {
			return result{}, err
		}
		insurer, err := idOf(in.Insurer, s.contactID)
		if err != nil {
			return result{}, err
		}
		b.set("insurerContactId", insurer)
		if in.Assets != nil {
			ids := make([]string, len(in.Assets))
			for i, ref := range in.Assets {
				if ids[i], err = s.assetID(ref); err != nil {
					return result{}, err
				}
			}
			b["assetIds"] = ids
		}
		var saved contract.InsurancePolicy
		verb := "Created"
		if in.Policy != "" {
			verb = "Saved"
			policy, err := s.resolvePolicy(in.Policy)
			if err != nil {
				return result{}, err
			}
			if b, err = changes(b.set("archived", in.Archived)); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpInsurancePoliciesUpdate, b, policy.ID); err != nil {
				return result{}, err
			}
		} else {
			if err := b.needs("an insurance policy", "title", "title", "premiumMinor", "premiumMinor", "startDate", "startDate"); err != nil {
				return result{}, err
			}
			if saved, err = send(s, contract.OpInsurancePoliciesCreate, b); err != nil {
				return result{}, err
			}
		}
		summary := verb + " \"" + saved.Title + "\""
		if deadline := or(saved.CancellationDeadline, ""); deadline != "" {
			summary += ": cancel by " + deadline
		}
		return result{summary: summary + ".", data: policyRow(saved)}, nil
	}),
}
