package push

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// Per person; the one renewed longest ago makes room for a new one.
const maxDevices = 20

// devicesOf are the person's devices, the last added first.
func devicesOf(c *app.Ctx, userID string) ([]row.PushSubscription, error) {
	return db.List[row.PushSubscription](c.DB, "WHERE user_id = ? ORDER BY created_at DESC, id", userID)
}

func deviceOf(c *app.Ctx, userID, id string) (row.PushSubscription, error) {
	found, err := db.Find[row.PushSubscription](c.DB, "WHERE id = ? AND user_id = ?", id, userID)
	if err != nil {
		return row.PushSubscription{}, err
	}
	if found == nil {
		return row.PushSubscription{}, app.NotFound("Device")
	}
	return *found, nil
}

// valuesOf is the row of the caller's browser: the session they are signed in with and the address it reaches the app
// at (origin).
func valuesOf(c *app.Ctx, origin string, in contract.PushDeviceRequest) (db.Set, error) {
	if !usableKeys(in.Keys.P256dh, in.Keys.Auth) {
		return nil, app.InvalidField("keys", "These are not the keys of a push subscription")
	}
	return db.Set{"user_id": c.User.ID, "session_id": c.Principal.Session.ID, "origin": origin, "endpoint": in.Endpoint,
		"p256dh": in.Keys.P256dh, "auth": in.Keys.Auth, "label": in.Label}, nil
}

func wireDevice(d row.PushSubscription) contract.PushDevice {
	return contract.PushDevice{ID: d.ID, Kind: "browser", Label: d.Label, CreatedAt: d.CreatedAt, LastSentAt: d.LastSentAt}
}

// Devices are the caller's devices and the key a browser subscribes with.
func Devices(c *app.Ctx) (out contract.PushDevicesResponse, err error) {
	if _, out.PublicKey, err = vapidKey(); err != nil {
		return out, err
	}
	devices, err := devicesOf(c, c.User.ID)
	if err != nil {
		return out, err
	}
	phones, err := phonesOf(c, c.User.ID, c.Now)
	out.Items = make([]contract.PushDevice, 0, len(devices)+len(phones))
	for _, d := range devices {
		out.Items = append(out.Items, wireDevice(d))
	}
	for _, d := range phones {
		out.Items = append(out.Items, contract.PushDevice{ID: d.ID, Kind: "app", Label: d.Label, CreatedAt: d.CreatedAt, LastSentAt: d.LastSentAt})
	}
	return out, err
}

// Add switches push on for a browser. A browser has one address, so the row of whoever used it before (somebody else,
// or the person in an earlier session) is replaced.
func Add(c *app.Ctx, origin string, in contract.PushDeviceRequest) (out contract.PushDevice, err error) {
	set, err := valuesOf(c, origin, in)
	if err != nil {
		return out, err
	}
	err = c.Tx(func() error {
		if _, err := db.Delete[row.PushSubscription](c.DB, "WHERE endpoint = ? OR id IN (SELECT id FROM push_subscriptions"+
			" WHERE user_id = ? ORDER BY updated_at DESC LIMIT -1 OFFSET ?)", in.Endpoint, c.User.ID, maxDevices-1); err != nil {
			return err
		}
		d, err := db.Insert[row.PushSubscription](c.DB, set)
		out = wireDevice(d)
		return err
	})
	return out, err
}

// Renew is what an open app sends now and then for its own browser: the address changes, and so does the session after
// a new login. 404 once the device was removed or signed out, so that one is not switched on again behind the person's
// back.
func Renew(c *app.Ctx, origin, id string, in contract.PushDeviceRequest) (out contract.PushDevice, err error) {
	if _, err = deviceOf(c, c.User.ID, id); err != nil {
		return out, err
	}
	set, err := valuesOf(c, origin, in)
	if err != nil {
		return out, err
	}
	err = c.Tx(func() error {
		if _, err := db.Delete[row.PushSubscription](c.DB, "WHERE endpoint = ? AND id != ?", in.Endpoint, id); err != nil {
			return err
		}
		d, err := db.UpdateOne[row.PushSubscription](c.DB, set, "WHERE id = ?", id)
		if err != nil || d == nil {
			if err == nil {
				err = app.NotFound("Device")
			}
			return err
		}
		out = wireDevice(*d)
		return nil
	})
	return out, err
}

// Remove switches push off for one of the caller's devices.
func Remove(c *app.Ctx, id string) error {
	if d, err := phoneOf(c, id); err != nil {
		return err
	} else if d != nil {
		return removePhone(c, id)
	}
	if _, err := deviceOf(c, c.User.ID, id); err != nil {
		return err
	}
	_, err := db.Delete[row.PushSubscription](c.DB, "WHERE id = ?", id)
	return err
}
