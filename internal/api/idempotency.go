package api

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"
	"unicode/utf16"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/clock"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

const (
	pendingTakeoverMS = 60_000
	keyRetentionMS    = 90 * dates.DayMS
	// No endpoint's body comes near this; a body nested deeper is refused, not followed.
	maxDigestDepth = 64
)

// claim is a request's proof that it carries out the action: the row and the updated_at the claim wrote. A nil claim is a
// request without a key.
type claim struct {
	s  *db.Session
	id string
	at dates.Instant
}

func idempotencyConflict(code, message string) *app.Error {
	return app.Conflict(message).With(map[string]any{"code": code})
}

func inProgress(untilTakeoverMS int64) error {
	return app.Conflict("The request with this Idempotency-Key is still being carried out").With(map[string]any{
		"code":              contract.IdempotencyConflictCodeIdempotencyInProgress,
		"retryAfterSeconds": int64(math.Max(1, math.Ceil(float64(untilTakeoverMS)/1000))),
	})
}

// keyOf is the Idempotency-Key of a request to an endpoint that takes one, "" without. The caller's own key in the body
// (costs, settlements, receipts, completions) takes its place.
func keyOf(e *contract.Meta, r *http.Request, in *input) (string, error) {
	if !e.IdempotencyKey {
		return "", nil
	}
	if body, ok := in.body.(*schema.Obj); ok && body.Has("idempotencyKey") {
		return "", nil
	}
	values := r.Header.Values(contract.IdempotencyKeyHeader)
	if len(values) == 0 {
		return "", nil
	}
	key, issues := contract.IdempotencyKeySchema.Parse(strings.Join(values, ", "))
	if len(issues) > 0 {
		return "", app.InvalidIn("header", contract.IdempotencyKeyHeader,
			fmt.Sprintf("Expected %d to %d characters.", contract.IdempotencyKeyMinLength, contract.IdempotencyKeyMaxLength))
	}
	return key.(string), nil
}

// claimRequest decides what a request with a key does: carry it out (a new row, or one that has been silent for a minute
// and is taken over), repeat the stored answer, or refuse.
func claimRequest(c *app.Ctx, e *contract.Meta, call *Call, in *input) (*claim, *answer, error) {
	if call.Principal == nil {
		return nil, nil, nil
	}
	key, err := keyOf(e, call.R, in)
	if err != nil || key == "" {
		return nil, nil, err
	}
	digest, err := requestDigest(e, call, in)
	if err != nil {
		return nil, nil, err
	}
	at := c.Instant()
	var mine *claim
	var replay *answer
	err = c.Tx(func() error {
		existing, err := db.Find[row.IdempotencyKey](c.DB, "WHERE user_id = ? AND key = ?", c.User.ID, key)
		if err != nil {
			return err
		}
		if existing == nil {
			created, err := db.Insert[row.IdempotencyKey](c.DB, db.Set{"user_id": c.User.ID, "key": key, "operation": e.ID,
				"request_digest": digest, "created_at": at, "updated_at": at})
			mine = &claim{c.DB, created.ID, at}
			return err
		}
		if existing.Operation != e.ID || existing.RequestDigest != digest {
			return idempotencyConflict(contract.IdempotencyConflictCodeIdempotencyKeyReused,
				"The Idempotency-Key was used for another request")
		}
		if existing.State == "done" {
			replay = &answer{status: http.StatusOK}
			if existing.Response == nil || existing.Status != nil && *existing.Status == http.StatusNoContent {
				replay.status = http.StatusNoContent
			} else {
				replay.body = []byte(*existing.Response)
			}
			call.W.Header().Set(contract.IdempotencyReplayedHeader, "true")
			return nil
		}
		if silent := c.Now - int64(existing.UpdatedAt); silent < pendingTakeoverMS {
			return inProgress(pendingTakeoverMS - silent)
		}
		mine = &claim{c.DB, existing.ID, at}
		_, err = db.Update[row.IdempotencyKey](c.DB, db.Set{"updated_at": at}, "WHERE id = ?", existing.ID)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	return mine, replay, nil
}

const owned = "WHERE id = ? AND state = 'pending' AND updated_at = ?"

// complete keeps the answer for a repeat. A failure to keep it is logged and costs nothing else, and a request that was
// taken over meanwhile cannot keep its answer: the one that took over does.
func (k *claim) complete(operation string, a *answer) {
	if k == nil {
		return
	}
	var body *string
	if a.status != http.StatusNoContent {
		text := string(a.body)
		body = &text
	}
	kept, err := db.Update[row.IdempotencyKey](k.s, db.Set{"state": "done", "status": a.status, "response": body,
		"updated_at": dates.Instant(clock.Now())}, owned, k.id, k.at)
	if err != nil {
		logs.Error("idempotency.store_failed", err, "endpoint", operation)
	} else if len(kept) == 0 {
		logs.Failed("idempotency.claim_lost", "endpoint", operation)
	}
}

// release frees the key of a request that failed.
func (k *claim) release(operation string) {
	if k == nil {
		return
	}
	if _, err := db.Delete[row.IdempotencyKey](k.s, owned, k.id, k.at); err != nil {
		logs.Error("idempotency.release_failed", err, "endpoint", operation)
	}
}

// PruneKeys deletes the keys made more than 90 days ago.
func PruneKeys(s *db.Session, now int64) (int64, error) {
	return db.Delete[row.IdempotencyKey](s, "WHERE created_at < ?", now-keyRetentionMS)
}

func compareUTF16(a, b string) int {
	return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
}

// canonical is a body with its keys in order and its files as name, size and hash.
func canonical(v any, depth int) (any, error) {
	switch v := v.(type) {
	case *schema.File:
		sum := sha256.Sum256(v.Bytes)
		inner := schema.NewObj()
		inner.Set("name", v.Name)
		inner.Set("size", float64(len(v.Bytes)))
		inner.Set("sha256", hex.EncodeToString(sum[:]))
		o := schema.NewObj()
		o.Set("$file", inner)
		return o, nil
	case []any:
		if depth >= maxDigestDepth {
			return nil, tooDeep()
		}
		out := make([]any, len(v))
		for i, item := range v {
			var err error
			if out[i], err = canonical(item, depth+1); err != nil {
				return nil, err
			}
		}
		return out, nil
	case *schema.Obj:
		if depth >= maxDigestDepth {
			return nil, tooDeep()
		}
		o := schema.NewObj()
		for _, k := range slices.SortedFunc(slices.Values(v.Keys), compareUTF16) {
			item, err := canonical(v.M[k], depth+1)
			if err != nil {
				return nil, err
			}
			o.Set(k, item)
		}
		return o, nil
	}
	return v, nil
}

func tooDeep() error {
	return app.InvalidIn("header", contract.IdempotencyKeyHeader, fmt.Sprintf(
		"The body is nested more than %d levels deep; send it without an %s.", maxDigestDepth, contract.IdempotencyKeyHeader))
}

// requestDigest says what a request is, for telling a repeat from another request that reuses the key: the operation, the
// path, the query, the body as it was sent and what the caller may do (a stored answer must not outlive the privileges
// that made it).
func requestDigest(e *contract.Meta, call *Call, in *input) (string, error) {
	query := [][2]string{}
	for _, p := range parseQuery(call.R.URL.RawQuery) {
		query = append(query, [2]string{p.key, p.value.(string)})
	}
	slices.SortStableFunc(query, func(a, b [2]string) int {
		return cmp.Or(compareUTF16(a[0], b[0]), compareUTF16(a[1], b[1]))
	})
	var body any
	if in.rawBody != schema.Undefined {
		var err error
		if body, err = canonical(in.rawBody, 0); err != nil {
			return "", err
		}
	}
	scopes := slices.Sorted(slices.Values(call.Principal.Scopes))
	raw, err := json.Marshal([]any{e.ID, call.R.URL.EscapedPath(), query, body,
		call.Principal.User.Role + ":" + strings.Join(scopes, " ")})
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}
