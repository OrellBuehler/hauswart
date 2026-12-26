package core

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/config"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const householdID = "household"

// Household is the household's row with its settings read.
type Household struct {
	row.Household
	Settings contract.HouseholdSettings
}

// GetHousehold is the one household, created on first use. The time zone always follows HAUSWART_TZ: the stored value
// only records what the configuration said last.
func GetHousehold(c *app.Ctx) (h Household, err error) {
	r, err := db.Get[row.Household](c.DB, householdID)
	zone := config.TimeZone()
	if err == nil && (r == nil || r.Timezone != zone) {
		r, err = db.InsertOr[row.Household](c.DB, db.Set{"id": householdID, "timezone": zone, "settings": map[string]any{}},
			"ON CONFLICT(id) DO UPDATE SET timezone = excluded.timezone, updated_at = excluded.updated_at")
	}
	if err != nil {
		return h, err
	}
	raw := r.Settings
	if len(raw) == 0 {
		raw = []byte("{}")
	}
	settings, err := schema.Stored[contract.HouseholdSettings](contract.HouseholdSettingsSchema, raw, "household settings")
	return Household{*r, settings}, err
}

func updateHousehold(c *app.Ctx, patch contract.UpdateHouseholdRequest) (before, after Household, err error) {
	err = c.Tx(func() error {
		if before, err = GetHousehold(c); err != nil {
			return err
		}
		settings := before.Settings
		if p := patch.Settings; p != nil {
			settings.DueSoonDays = or(p.DueSoonDays, settings.DueSoonDays)
			settings.DigestTime = or(p.DigestTime, settings.DigestTime)
			settings.DefectDeadlineMonths = or(p.DefectDeadlineMonths, settings.DefectDeadlineMonths)
			if p.IntegrationHostAllowlist != nil {
				settings.IntegrationHostAllowlist = []string{}
				for _, entry := range p.IntegrationHostAllowlist {
					if host, ok := contract.NormalizeHostEntry(entry); ok && !slices.Contains(settings.IntegrationHostAllowlist, host) {
						settings.IntegrationHostAllowlist = append(settings.IntegrationHostAllowlist, host)
					}
				}
			}
		}
		set := db.From(patch, "settings")
		set["settings"] = settings
		r, err := db.UpdateOne[row.Household](c.DB, set, "WHERE id = ?", householdID)
		if err == nil {
			after = Household{*r, settings}
		}
		return err
	})
	return before, after, err
}

// wireHousehold: the host allow-list is administrators' business (the admin scope), like the rest of the integration setup.
func wireHousehold(c *app.Ctx, h Household) contract.Household {
	out := wire[contract.Household](h.Household, "Settings", "Currencies", "Features")
	out.Settings = h.Settings
	if !c.Principal.Has("admin") {
		out.Settings.IntegrationHostAllowlist = nil
	}
	out.Currencies = contract.Currencies
	out.Features = contract.APIFeatures
	return out
}

func ReadHousehold(c *app.Ctx) (contract.Household, error) {
	h, err := GetHousehold(c)
	return wireHousehold(c, h), err
}

func UpdateHousehold(c *app.Ctx, patch contract.UpdateHouseholdRequest) (contract.Household, error) {
	before, after, err := updateHousehold(c, patch)
	if err != nil {
		return contract.Household{}, err
	}
	// Defect deadlines derived from the handover date follow it.
	if !same(after.HandoverDate, before.HandoverDate) || after.Settings.DefectDeadlineMonths != before.Settings.DefectDeadlineMonths {
		if err := recomputeHandoverDeadlines(c); err != nil {
			return contract.Household{}, err
		}
	}
	// The lead window decides which tasks count as "open": refresh them now, not at the next tick.
	if after.Settings.DueSoonDays != before.Settings.DueSoonDays {
		if err := EvaluateAll(c); err != nil {
			return contract.Household{}, err
		}
	}
	return wireHousehold(c, after), nil
}
