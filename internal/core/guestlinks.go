package core

// Guest links open chosen documentation, contacts and devices to people without an account, at `/g/<token>`.

import (
	"encoding/json/v2"
	"errors"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/auth"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

const (
	// maxPINFailures is the number of wrong PINs in a row after which a link closes until a member sets the PIN again.
	maxPINFailures      = 30
	guestViewTouchMS    = 10 * 60 * 1000
	deadLinkRetentionMS = 30 * 24 * 60 * 60 * 1000
)

// guestSelection is what a link shows, as sections_json keeps it.
type guestSelection struct {
	Sections []string `json:"sections"`
	PageIDs  []string `json:"pageIds"`
}

func selectionOf(l row.GuestLink) (guestSelection, error) {
	var out guestSelection
	if err := json.Unmarshal(l.Sections, &out); err != nil || out.Sections == nil || out.PageIDs == nil {
		return out, errors.New("stored guest link sections is invalid")
	}
	return out, nil
}

func guestLinkStatus(l row.GuestLink, now int64) string {
	switch {
	case l.RevokedAt != nil:
		return contract.GuestLinkStatusRevoked
	case int64(l.ExpiresAt) <= now:
		return contract.GuestLinkStatusExpired
	case l.StartsAt != nil && int64(*l.StartsAt) > now:
		return contract.GuestLinkStatusScheduled
	}
	return contract.GuestLinkStatusActive
}

type guestLinkRecord struct {
	row.GuestLink
	CreatedByName *string
}

func queryGuestLinks(c *app.Ctx, rest string, args ...any) ([]guestLinkRecord, error) {
	return db.Query[guestLinkRecord](c.DB, "SELECT "+row.GuestLinkTable.Cols("g")+`, coalesce(u.display_name, u.username)
		FROM guest_links g LEFT JOIN users u ON u.id = g.created_by `+rest, args...)
}

func wireGuestLink(c *app.Ctx, l guestLinkRecord) (contract.GuestLink, error) {
	selection, err := selectionOf(l.GuestLink)
	out := wire[contract.GuestLink](l, "Status", "HasPIN", "PINLocked", "Sections", "PageIDs")
	out.Status = guestLinkStatus(l.GuestLink, c.Now)
	out.HasPIN = l.PINHash != nil
	out.PINLocked = l.PINHash != nil && l.PINFailures >= maxPINFailures
	out.Sections, out.PageIDs = selection.Sections, selection.PageIDs
	return out, err
}

func ListGuestLinks(c *app.Ctx) (out contract.Page[contract.GuestLink], err error) {
	links, err := queryGuestLinks(c, "ORDER BY g.created_at DESC, g.id DESC")
	if err != nil {
		return out, err
	}
	out.Items = make([]contract.GuestLink, len(links))
	for i, l := range links {
		if out.Items[i], err = wireGuestLink(c, l); err != nil {
			return out, err
		}
	}
	return out, nil
}

func getGuestLink(c *app.Ctx, id string) (contract.GuestLink, error) {
	links, err := queryGuestLinks(c, "WHERE g.id = ?", id)
	if err != nil || len(links) == 0 {
		return contract.GuestLink{}, orNotFound(err, "Guest link")
	}
	return wireGuestLink(c, links[0])
}

// openGuestLink is the link for a change, which a revoked one takes no more of.
func openGuestLink(c *app.Ctx, id string) (row.GuestLink, error) {
	l, err := db.Get[row.GuestLink](c.DB, id)
	if err != nil || l == nil {
		return row.GuestLink{}, orNotFound(err, "Guest link")
	}
	if l.RevokedAt != nil {
		return row.GuestLink{}, app.Conflict("The guest link is revoked")
	}
	return *l, nil
}

func checkGuestWindow(c *app.Ctx, startsAt *dates.Instant, expiresAt dates.Instant) error {
	switch {
	case int64(expiresAt) <= c.Now:
		return app.InvalidField("expiresAt", "Must be in the future")
	case int64(expiresAt) > c.Now+contract.MaxGuestLinkDays*24*60*60*1000:
		return app.InvalidField("expiresAt", "At most "+strconv.Itoa(contract.MaxGuestLinkDays)+" days from now")
	}
	return checkGuestStart(startsAt, expiresAt)
}

func checkGuestStart(startsAt *dates.Instant, expiresAt dates.Instant) error {
	if startsAt != nil && *startsAt >= expiresAt {
		return app.InvalidField("startsAt", "Must be before the expiry")
	}
	return nil
}

func checkGuestPages(c *app.Ctx, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	found, err := db.Query[string](c.DB, "SELECT id FROM doc_pages WHERE id IN (?)", db.In(ids))
	if err == nil && slices.ContainsFunc(ids, func(id string) bool { return !slices.Contains(found, id) }) {
		err = app.InvalidField("pageIds", "A page does not exist")
	}
	return err
}

func guestURL(origin, token string) string { return origin + "/g/" + token }

// createdGuestLink is the link with its address, which is only ever shown this once.
func createdGuestLink(c *app.Ctx, id, origin, token string) (contract.CreatedGuestLink, error) {
	link, err := getGuestLink(c, id)
	return contract.CreatedGuestLink{GuestLink: link, URL: guestURL(origin, token)}, err
}

func CreateGuestLink(c *app.Ctx, in contract.CreateGuestLinkRequest, origin string) (out contract.CreatedGuestLink, err error) {
	if err := checkGuestWindow(c, in.StartsAt, in.ExpiresAt); err != nil {
		return out, err
	}
	if err := checkGuestPages(c, in.PageIDs); err != nil {
		return out, err
	}
	var pinHash *string
	if in.PIN != nil {
		pinHash = ptr(auth.HashPassword(*in.PIN))
	}
	token := secrets.Token()
	err = c.Tx(func() error {
		set := db.From(in, "pin", "sections", "pageIds", "locale")
		set["created_by"] = c.User.ID
		set["token_hash"] = secrets.Hash(token)
		set["pin_hash"] = pinHash
		set["sections_json"] = guestSelection{Sections: in.Sections, PageIDs: in.PageIDs}
		set["locale"] = or(in.Locale, c.User.Locale)
		l, err := db.Insert[row.GuestLink](c.DB, set)
		if err == nil {
			out, err = createdGuestLink(c, l.ID, origin, token)
		}
		return err
	})
	return out, err
}

func UpdateGuestLink(c *app.Ctx, id string, patch contract.UpdateGuestLinkRequest) (out contract.GuestLink, err error) {
	set := db.From(patch, "startsAt", "expiresAt", "pin", "sections", "pageIds")
	if patch.PIN.Set {
		// The hash is slow and so made before the transaction.
		var pinHash *string
		if patch.PIN.V != nil {
			pinHash = ptr(auth.HashPassword(*patch.PIN.V))
		}
		set["pin_hash"], set["pin_failures"] = pinHash, 0
	}
	err = c.Tx(func() error {
		l, err := openGuestLink(c, id)
		if err != nil {
			return err
		}
		startsAt := patch.StartsAt.Or(l.StartsAt)
		expiresAt := or(patch.ExpiresAt, l.ExpiresAt)
		// An unchanged expiry may be in the past already (an expired link being edited): only a new value is held to
		// the window.
		if patch.ExpiresAt != nil {
			err = checkGuestWindow(c, startsAt, expiresAt)
		} else if patch.StartsAt.Set {
			err = checkGuestStart(startsAt, expiresAt)
		}
		if err != nil {
			return err
		}
		selection, err := selectionOf(l)
		if err != nil {
			return err
		}
		if err := checkGuestPages(c, patch.PageIDs); err != nil {
			return err
		}
		if patch.Sections != nil {
			selection.Sections = patch.Sections
		}
		if patch.PageIDs != nil {
			selection.PageIDs = patch.PageIDs
		}
		set["starts_at"], set["expires_at"], set["sections_json"] = startsAt, expiresAt, selection
		if _, err := db.Update[row.GuestLink](c.DB, set, "WHERE id = ?", id); err != nil {
			return err
		}
		out, err = getGuestLink(c, id)
		return err
	})
	return out, err
}

// RotateGuestLink gives the link a new address; the old one stops working at once.
func RotateGuestLink(c *app.Ctx, id, origin string) (out contract.CreatedGuestLink, err error) {
	token := secrets.Token()
	err = c.Tx(func() error {
		if _, err := openGuestLink(c, id); err != nil {
			return err
		}
		if _, err := db.Update[row.GuestLink](c.DB, db.Set{"token_hash": secrets.Hash(token)}, "WHERE id = ?", id); err != nil {
			return err
		}
		out, err = createdGuestLink(c, id, origin, token)
		return err
	})
	return out, err
}

func RevokeGuestLink(c *app.Ctx, id string) error {
	return c.Tx(func() error {
		l, err := db.Get[row.GuestLink](c.DB, id)
		if err != nil || l == nil {
			return orNotFound(err, "Guest link")
		}
		if l.RevokedAt != nil {
			return nil
		}
		_, err = db.Update[row.GuestLink](c.DB, db.Set{"revoked_at": c.Instant()}, "WHERE id = ?", id)
		return err
	})
}

// findGuestLink is the row behind a token whatever its state (the caller decides what is open); nil if unknown.
func findGuestLink(c *app.Ctx, token string) (*row.GuestLink, error) {
	if !shareToken.MatchString(token) {
		return nil, nil
	}
	hash := secrets.Hash(token)
	l, err := db.Find[row.GuestLink](c.DB, "WHERE token_hash = ?", hash)
	if l == nil || !sameHash(l.TokenHash, hash) {
		return nil, err
	}
	return l, err
}

// RecordGuestView counts a visit, at most one every ten minutes. Visits are not changes to the link.
func RecordGuestView(c *app.Ctx, l row.GuestLink) error {
	if l.LastViewedAt != nil && c.Now-int64(*l.LastViewedAt) < guestViewTouchMS {
		return nil
	}
	_, err := c.DB.Exec("UPDATE guest_links SET last_viewed_at = ?, view_count = view_count + 1 WHERE id = ?", c.Now, l.ID)
	return err
}

func addPINFailure(c *app.Ctx, id string) error {
	_, err := c.DB.Exec("UPDATE guest_links SET pin_failures = pin_failures + 1 WHERE id = ?", id)
	return err
}

func clearPINFailures(c *app.Ctx, l row.GuestLink) error {
	if l.PINFailures == 0 {
		return nil
	}
	_, err := c.DB.Exec("UPDATE guest_links SET pin_failures = 0 WHERE id = ?", l.ID)
	return err
}

// PurgeDeadShareLinks deletes guest links that were revoked or expired more than 30 days ago and calendar feeds that
// were revoked that long ago. Until then the rows keep their hashes, so the old addresses stay dead; afterwards an
// address no longer matches anything, which looks the same.
func PurgeDeadShareLinks(c *app.Ctx) (links, feeds int64, err error) {
	cutoff := dates.Instant(c.Now - deadLinkRetentionMS)
	links, err = db.Delete[row.GuestLink](c.DB, "WHERE revoked_at < ? OR expires_at < ?", cutoff, cutoff)
	if err != nil {
		return links, 0, err
	}
	feeds, err = db.Delete[row.IcalFeed](c.DB, "WHERE revoked_at < ?", cutoff)
	return links, feeds, err
}
