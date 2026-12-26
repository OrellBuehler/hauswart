package core

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"errors"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/js"
	"github.com/orellbuehler/hauswart/internal/netguard"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/secrets"
)

// connectionOwner is nil for a kind that belongs to the household.
func connectionOwner(kind, userID string) *string {
	if contract.IntegrationLevels[kind] == "household" {
		return nil
	}
	return &userID
}

// ConnectionOf is the connection of a kind: the person's own, or the household's with a nil user. Nil when there is none.
func ConnectionOf(c *app.Ctx, kind string, userID *string) (*row.Connection, error) {
	return db.Find[row.Connection](c.DB, "WHERE kind = ? AND user_id IS ?", kind, userID)
}

// EnabledConnections is what adapters iterate.
func EnabledConnections(c *app.Ctx, kind string) ([]row.Connection, error) {
	return db.List[row.Connection](c.DB, "WHERE kind = ? AND enabled = 1", kind)
}

func connectionConfig(conn row.Connection) (map[string]any, error) {
	config := map[string]any{}
	err := json.Unmarshal(conn.Config, &config)
	return config, err
}

// ResolveConnection decrypts the token and says what the connection may reach. A token that cannot be read is an
// *IntegrationError.
func ResolveConnection(c *app.Ctx, conn row.Connection) (ResolvedConnection, error) {
	token, err := secrets.Decrypt(conn.TokenEnc)
	if err != nil {
		return ResolvedConnection{}, &IntegrationError{Code: "token_unreadable",
			Message: "The stored access token cannot be read. Enter it again.", Cause: err}
	}
	// Household-wide connections and those of administrators, looked up now so that a demotion applies at once.
	loopback := conn.UserID == nil
	if !loopback {
		if loopback, err = found(c, "SELECT EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'admin')", *conn.UserID); err != nil {
			return ResolvedConnection{}, err
		}
	}
	config, err := connectionConfig(conn)
	return ResolvedConnection{ID: conn.ID, Kind: conn.Kind, UserID: conn.UserID, BaseURL: conn.BaseURL, Token: token,
		AllowInsecureTLS: conn.AllowInsecureTls, AllowLoopback: loopback, Config: config}, err
}

// wireConnection is what the API shows of the connection of a kind, never the token. conn is nil when there is none.
func wireConnection(kind string, conn *row.Connection, showAddress bool) (contract.Integration, error) {
	adapter, available := Integrations.Get(kind)
	out := contract.Integration{Kind: kind, Level: contract.IntegrationLevels[kind], Available: available,
		Capabilities: adapter.Capabilities, Config: map[string]any{}, Status: contract.IntegrationStatusUnknown}
	if conn == nil {
		return out, nil
	}
	out.Configured, out.Enabled, out.AllowInsecureTls = true, conn.Enabled, conn.AllowInsecureTls
	out.Status, out.LastError, out.ConsecutiveFailures = conn.Status, conn.LastError, conn.ConsecutiveFailures
	out.LastOkAt, out.LastCheckedAt = conn.LastOkAt, conn.LastCheckedAt
	if !showAddress {
		return out, nil
	}
	out.BaseURL = &conn.BaseURL
	var err error
	out.Config, err = connectionConfig(*conn)
	return out, err
}

// ListIntegrations is one entry per kind: the household's connection, or the caller's own for kinds each person connects.
func ListIntegrations(c *app.Ctx) (contract.Page[contract.Integration], error) {
	out := contract.Page[contract.Integration]{}
	for _, kind := range contract.IntegrationKinds {
		conn, err := ConnectionOf(c, kind, connectionOwner(kind, c.User.ID))
		if err != nil {
			return out, err
		}
		view, err := wireConnection(kind, conn, contract.IntegrationLevels[kind] == "user" || c.Principal.Has("admin"))
		if err != nil {
			return out, err
		}
		out.Items = append(out.Items, view)
	}
	return out, nil
}

// writableOwner is the owner of the connection the caller may change: household connections are administrators' business.
func writableOwner(c *app.Ctx, kind string) (*string, error) {
	if contract.IntegrationLevels[kind] == "household" {
		if err := c.Principal.RequireScopes("admin"); err != nil {
			return nil, err
		}
	}
	return connectionOwner(kind, c.User.ID), nil
}

const badAddress = "Enter a valid http:// or https:// address."

// normaliseConnection tidies what a person entered, by the adapter's own rules where it has them.
func normaliseConnection(kind, baseURL string, config map[string]any) (string, map[string]any, error) {
	if adapter, ok := Integrations.Get(kind); ok && adapter.Validate != nil {
		baseURL, config, err := adapter.Validate(baseURL, config)
		if failure, ok := errors.AsType[*IntegrationError](err); ok {
			err = app.InvalidField("baseUrl", failure.Message)
		}
		return baseURL, config, err
	}
	u, ok := netguard.ParseURL(js.Trim(baseURL))
	if !ok || u.Scheme != "http" && u.Scheme != "https" || u.User != nil && u.User.String() != "" {
		return "", nil, app.InvalidField("baseUrl", badAddress)
	}
	return u.Scheme + "://" + u.Host + strings.TrimRight(u.EscapedPath(), "/"), config, nil
}

// vetConnectionTarget checks where a person may point a connection when it is saved (the adapter's requests repeat the
// address rules). Members of the household may only use hosts on the household's allow-list for the kinds each person
// connects themselves, because the server fetches that address on their behalf; administrators may use any host (and
// saving never adds one to the list). For everybody the host, after name resolution, must not be link-local or a cloud
// metadata endpoint, and loopback is for administrators and household connections.
func vetConnectionTarget(ctx context.Context, c *app.Ctx, kind, baseURL string) error {
	address := js.Trim(baseURL)
	u, ok := netguard.ParseURL(address)
	if !ok || u.Scheme != "http" && u.Scheme != "https" {
		return app.InvalidField("baseUrl", badAddress)
	}
	admin := c.Principal.Has("admin")
	if !admin && contract.IntegrationLevels[kind] == "user" {
		household, err := GetHousehold(c)
		if err != nil {
			return err
		}
		if !netguard.HostAllowed(address, household.Settings.IntegrationHostAllowlist) {
			return app.Forbidden("The host " + u.Host + " is not on the household's list of allowed hosts. Ask an administrator to add it (Settings, Household) or to connect it for you.")
		}
	}
	err := netguard.AssertHostAllowed(ctx, address, admin)
	if policy, ok := errors.AsType[*netguard.PolicyError](err); ok {
		if policy.Reason == netguard.Loopback {
			return app.Forbidden(policy.Error())
		}
		return app.InvalidField("baseUrl", policy.Error())
	}
	return err
}

// validToken: visible ASCII, as an HTTP header can carry it.
func validToken(token string) bool {
	return len(token) <= 4096 && strings.IndexFunc(token, func(r rune) bool { return r < 0x21 || r > 0x7e }) < 0
}

// SaveIntegration creates or updates the caller's connection of a kind. A changed address needs the token again, so a
// stored token can never be redirected to another host by an address edit.
func SaveIntegration(ctx context.Context, c *app.Ctx, kind string, in contract.SaveIntegrationRequest) (contract.Integration, error) {
	var none contract.Integration
	owner, err := writableOwner(c, kind)
	if err != nil {
		return none, err
	}
	if err := vetConnectionTarget(ctx, c, kind, in.BaseURL); err != nil {
		return none, err
	}
	var saved *row.Connection
	err = c.Tx(func() error {
		existing, err := ConnectionOf(c, kind, owner)
		if err != nil {
			return err
		}
		config := in.Config
		if config == nil {
			config = map[string]any{}
			if existing != nil {
				if config, err = connectionConfig(*existing); err != nil {
					return err
				}
			}
		}
		baseURL, config, err := normaliseConnection(kind, in.BaseURL, config)
		if err != nil {
			return err
		}
		if adapter, ok := Integrations.Get(kind); ok && adapter.CheckReferences != nil && in.Config != nil {
			err := adapter.CheckReferences(c, config)
			if failure, ok := errors.AsType[*IntegrationError](err); ok {
				return app.InvalidField(cmp.Or(failure.Field, "config"), failure.Message)
			}
			if err != nil {
				return err
			}
		}
		token := ""
		if in.Token != nil {
			token = js.Trim(*in.Token)
		}
		if !validToken(token) {
			return app.InvalidField("token", "The access token contains invalid characters.")
		}
		moved := existing == nil || existing.BaseURL != baseURL
		if token == "" && moved {
			if existing != nil {
				return app.InvalidField("token", "Enter the access token again when the address changes.")
			}
			return app.InvalidField("token", "Enter the access token.")
		}
		set := db.Set{"base_url": baseURL, "allow_insecure_tls": in.AllowInsecureTls, "config_json": db.JSON{V: config},
			"enabled": or(in.Enabled, existing == nil || existing.Enabled)}
		if token != "" {
			if set["token_enc"], err = secrets.Encrypt(token); err != nil {
				return err
			}
		}
		if token != "" || moved {
			set["status"], set["consecutive_failures"] = contract.IntegrationStatusUnknown, 0
			set["last_error"], set["last_ok_at"], set["last_checked_at"] = nil, nil, nil
		}
		if existing != nil {
			saved, err = db.UpdateOne[row.Connection](c.DB, set, "WHERE id = ?", existing.ID)
			return err
		}
		set["kind"], set["user_id"] = kind, owner
		inserted, err := db.Insert[row.Connection](c.DB, set)
		saved = &inserted
		return err
	})
	if err != nil {
		return none, err
	}
	if err := OnConnectionChanged.Emit(c, kind); err != nil {
		return none, err
	}
	return wireConnection(kind, saved, true)
}

func DeleteIntegration(c *app.Ctx, kind string) error {
	owner, err := writableOwner(c, kind)
	if err != nil {
		return err
	}
	n, err := db.Delete[row.Connection](c.DB, "WHERE kind = ? AND user_id IS ?", kind, owner)
	if err != nil {
		return err
	}
	if n == 0 {
		return app.NotFound("Connection")
	}
	return OnConnectionChanged.Emit(c, kind)
}

// BackoffMS is how long to wait after so many failures: the base (0 is a minute) after one, doubling per further
// failure, 15 minutes at most.
func BackoffMS(failures, baseMS int64) int64 {
	if failures <= 0 {
		return 0
	}
	wait := cmp.Or(baseMS, 60_000)
	for range min(failures-1, 30) {
		if wait >= maxBackoffMS {
			break
		}
		wait *= 2
	}
	return min(maxBackoffMS, wait)
}

const maxBackoffMS = 15 * 60 * 1000

// DueForAttempt says whether a failing connection may be tried again; baseMS 0 is the default of a minute.
func DueForAttempt(conn row.Connection, now, baseMS int64) bool {
	return conn.ConsecutiveFailures == 0 || conn.LastCheckedAt == nil ||
		now-int64(*conn.LastCheckedAt) >= BackoffMS(conn.ConsecutiveFailures, baseMS)
}

func RecordConnectionOK(c *app.Ctx, id string) error {
	_, err := db.Update[row.Connection](c.DB, db.Set{"status": contract.IntegrationStatusOk, "last_error": nil,
		"last_ok_at": dates.Instant(c.Now), "last_checked_at": dates.Instant(c.Now), "consecutive_failures": 0}, "WHERE id = ?", id)
	return err
}

// RecordConnectionFailure counts a failure and answers how many there are in a row now.
func RecordConnectionFailure(c *app.Ctx, conn row.Connection, code string) (int64, error) {
	failures := conn.ConsecutiveFailures + 1
	_, err := db.Update[row.Connection](c.DB, db.Set{"status": contract.IntegrationStatusError, "last_error": code,
		"last_checked_at": dates.Instant(c.Now), "consecutive_failures": failures}, "WHERE id = ?", conn.ID)
	return failures, err
}

// TestIntegration runs the adapter's connection test and records the outcome as the connection's health.
func TestIntegration(ctx context.Context, c *app.Ctx, kind string) (contract.IntegrationTest, error) {
	var out contract.IntegrationTest
	owner, err := writableOwner(c, kind)
	if err != nil {
		return out, err
	}
	adapter, ok := Integrations.Get(kind)
	if !ok {
		return out, app.NewError(contract.ErrorCodeNotFound, "This integration is not available")
	}
	conn, err := ConnectionOf(c, kind, owner)
	if err != nil {
		return out, err
	}
	if conn == nil {
		return out, app.NotFound("Connection")
	}
	var result ConnectionTestResult
	resolved, err := ResolveConnection(c, *conn)
	if failure, ok := errors.AsType[*IntegrationError](err); ok {
		result.Error = failure
	} else if err != nil {
		return out, err
	} else {
		// The outcome is recorded as the connection's health, so a caller who goes away does not make it fail.
		result = adapter.Test(context.WithoutCancel(ctx), resolved)
	}
	if result.OK {
		err = RecordConnectionOK(c, conn.ID)
	} else {
		code := "unknown"
		if result.Error != nil {
			code = result.Error.Code
		}
		_, err = RecordConnectionFailure(c, *conn, code)
	}
	if err != nil {
		return out, err
	}
	fresh, err := ConnectionOf(c, kind, owner)
	if err != nil {
		return out, err
	}
	out.Ok = result.OK
	if result.Error != nil {
		out.Error = &contract.IntegrationTestError{Code: result.Error.Code, Message: result.Error.Message}
	}
	if result.Info != nil {
		out.Info = &result.Info
	}
	out.Integration, err = wireConnection(kind, cmp.Or(fresh, conn), true)
	return out, err
}

// runOperation asks the connection of the kind; an *IntegrationError has become an API error.
func runOperation(ctx context.Context, c *app.Ctx, kind string, userID *string, operation string, query map[string]string) (any, error) {
	adapter, _ := Integrations.Get(kind)
	run, ok := adapter.Operations[operation]
	if !ok {
		return nil, app.NotFound("Integration")
	}
	conn, err := ConnectionOf(c, kind, userID)
	if err != nil {
		return nil, err
	}
	if conn == nil || !conn.Enabled {
		return nil, app.NotFound("Connection")
	}
	var out any
	resolved, err := ResolveConnection(c, *conn)
	if err == nil {
		out, err = run(ctx, c, resolved, query)
	}
	if failure, ok := errors.AsType[*IntegrationError](err); ok {
		return nil, app.NewError(contract.ErrorCodeUpstreamError, failure.Message).With(map[string]any{"code": failure.Code})
	}
	return out, err
}

// QueryIntegration asks the caller's connection of a kind a read-only question of the UI (an entity picker, a device
// list) and answers what the adapter says.
func QueryIntegration(ctx context.Context, c *app.Ctx, kind, operation string, query map[string]string) (any, error) {
	return runOperation(ctx, c, kind, connectionOwner(kind, c.User.ID), operation, query)
}
