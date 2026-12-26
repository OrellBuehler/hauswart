package core

import (
	"testing"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/golden"
	"github.com/orellbuehler/hauswart/internal/row"
)

// recordedPolicy is what the TypeScript functions take of a policy.
type recordedPolicy struct {
	ID                       string        `json:"id"`
	Title                    string        `json:"title"`
	Renewal                  string        `json:"renewal"`
	EndDate                  *string       `json:"endDate"`
	CancellationNoticeMonths *int64        `json:"cancellationNoticeMonths"`
	ArchivedAt               *recordedDate `json:"archivedAt"`
}

func (p recordedPolicy) row() row.InsurancePolicy {
	return row.InsurancePolicy{Renewal: p.Renewal, EndDate: p.EndDate, CancellationNoticeMonths: p.CancellationNoticeMonths}
}

func TestInsuranceAgainstTypeScript(t *testing.T) {
	golden.ReplayDB(t, "testdata/insurance.json.gz", map[string]any{
		"annualPremiumMinor": func(_ *app.Ctx, premium int64, period string) int64 { return premium * premiumsPerYear[period] },
		"cancellationDeadline": func(_ *app.Ctx, p recordedPolicy) *string {
			return cancellationDeadline(p.row())
		},
		"listPolicies": func(c *app.Ctx, q contract.ListInsurancePoliciesQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListInsurancePolicies(c, q)
		},
		"listAssetPolicies": func(c *app.Ctx, id string, q contract.AssetInsurancePoliciesQuery, page contract.PaginationQuery) (any, error) {
			q.Cursor, q.Limit = page.Cursor, page.Limit
			return ListAssetInsurancePolicies(c, id, q)
		},
		"getPolicy":    getPolicy,
		"createPolicy": createPolicy,
		"updatePolicy": updatePolicy,
		"deletePolicy": DeleteInsurancePolicy,
		"syncReminder": func(c *app.Ctx, p recordedPolicy) error {
			in := contract.InsurancePolicy{ID: p.ID, Title: p.Title, CancellationDeadline: cancellationDeadline(p.row())}
			if p.ArchivedAt != nil {
				in.ArchivedAt = p.ArchivedAt.instant()
			}
			return syncInsuranceReminder(c, in)
		},
		// A line inside the service that uses it.
	}, "reminderRefPrefix")
}
