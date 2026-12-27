package push

import (
	"context"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

// phone is an iPhone, with the name its app signed in under.
type phone struct {
	row.PushAppDevice
	Label string
}

func phonesWhere(c *app.Ctx, userID string, now int64, condition string, args ...any) ([]phone, error) {
	found, err := db.Query[struct {
		Device row.PushAppDevice
		Label  string
	}](c.DB, "SELECT "+row.PushAppDeviceTable.Cols("d")+", t.name FROM push_app_devices d JOIN api_tokens t ON t.id = d.token_id"+
		" WHERE d.user_id = ? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)"+condition+
		" ORDER BY d.created_at DESC, d.id", append([]any{userID, now}, args...)...)
	out := make([]phone, len(found))
	for i, d := range found {
		out[i] = phone{d.Device, d.Label}
	}
	return out, err
}

// phonesOf are the person's iPhones whose app is still signed in, the last added first.
func phonesOf(c *app.Ctx, userID string, now int64) ([]phone, error) {
	return phonesWhere(c, userID, now, "")
}

func onePhone(c *app.Ctx, condition, value string) (*phone, error) {
	found, err := phonesWhere(c, c.User.ID, c.Now, condition, value)
	if err != nil || len(found) == 0 {
		return nil, err
	}
	return &found[0], nil
}

// phoneOf is one of the caller's iPhones, nil when the id is none's.
func phoneOf(c *app.Ctx, id string) (*phone, error) { return onePhone(c, " AND d.id = ?", id) }

// callingPhone is the row of the calling app, nil while push is off there.
func callingPhone(c *app.Ctx) (*phone, error) {
	return onePhone(c, " AND d.token_id = ?", c.Principal.Token.ID)
}

func removePhone(c *app.Ctx, id string) error {
	_, err := db.Delete[row.PushAppDevice](c.DB, "WHERE id = ?", id)
	return err
}

// App says whether the calling app receives push.
func App(c *app.Ctx) (out contract.AppPush, err error) {
	key, err := configuredAppleKey()
	if err != nil {
		return out, err
	}
	out.Available = key != nil
	d, err := callingPhone(c)
	if d != nil {
		out.Enabled, out.RemindsItself, out.LastSentAt = true, d.RemindsItself, d.LastSentAt
	}
	return out, err
}

// AddApp takes what the calling app says about its phone. A phone has one address, so the row of whoever used the app there
// before is replaced.
func AddApp(c *app.Ctx, in contract.AppPushRequest) (out contract.AppPush, err error) {
	set := db.From(in)
	set["user_id"], set["token_id"] = c.User.ID, c.Principal.Token.ID
	err = c.Tx(func() error {
		if _, err := db.Delete[row.PushAppDevice](c.DB, "WHERE device_token = ? AND token_id != ?", in.DeviceToken, c.Principal.Token.ID); err != nil {
			return err
		}
		_, err := db.InsertOr[row.PushAppDevice](c.DB, set, "ON CONFLICT (token_id) DO UPDATE SET device_token = excluded.device_token,"+
			" environment = excluded.environment, reminds_itself = excluded.reminds_itself, updated_at = ?", c.Instant())
		return err
	})
	if err != nil {
		return out, err
	}
	return App(c)
}

// RenewApp is AddApp for an app that has push on already: 404 once the person removed the phone elsewhere, so that it is
// not switched on again behind their back.
func RenewApp(c *app.Ctx, in contract.AppPushRequest) (out contract.AppPush, err error) {
	d, err := callingPhone(c)
	if err != nil {
		return out, err
	}
	if d == nil {
		return out, app.NotFound("Device")
	}
	return AddApp(c, in)
}

// RemoveApp switches push off for the calling app; that it was off already is fine.
func RemoveApp(c *app.Ctx) error {
	d, err := callingPhone(c)
	if err != nil || d == nil {
		return err
	}
	return removePhone(c, d.ID)
}

// SendAppTest sends a message to the calling app.
func SendAppTest(ctx context.Context, c *app.Ctx) (out contract.PushTestResponse, err error) {
	d, err := callingPhone(c)
	if err != nil {
		return out, err
	}
	if d == nil {
		return out, app.NotFound("Device")
	}
	return sendTestToPhone(ctx, c, *d)
}
