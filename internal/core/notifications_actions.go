package core

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"regexp"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

const (
	// ActionDonePrefix starts the action id of the "done" button; phones post it back verbatim.
	ActionDonePrefix = "HW_DONE_"
	actionTokenTTLMS = 7 * 24 * 60 * 60 * 1000
)

var actionTokenForm = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func hashActionToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// mintActionToken is 24 random bytes in base64url; only the hash is stored.
func mintActionToken() (token, hash string) {
	b := make([]byte, 24)
	rand.Read(b)
	token = base64.RawURLEncoding.EncodeToString(b)
	return token, hashActionToken(token)
}

// parseDoneAction is the token inside a `HW_DONE_<token>` action id; the input is whatever a caller sends.
func parseDoneAction(action string) (string, bool) {
	token, ok := strings.CutPrefix(action, ActionDonePrefix)
	return token, ok && actionTokenForm.MatchString(token)
}

func actionGone(message string) error { return app.NewError(contract.ErrorCodeGone, message) }

// PerformDoneAction carries out a "done" tap on a notification: the token stands for the task occurrence it was about and
// the person it was sent to, who the completion is attributed to. Tapping twice answers with the first completion as long
// as it stands.
func PerformDoneAction(c *app.Ctx, action string) (out contract.NotificationActionResult, err error) {
	token, ok := parseDoneAction(action)
	unknown := app.NewError(contract.ErrorCodeNotFound, "Unknown action")
	if !ok {
		return out, unknown
	}
	hash := hashActionToken(token)
	// One transaction: a second tap waits and then finds the token used.
	err = c.Tx(func() error {
		delivery, err := db.Find[row.NotificationDelivery](c.DB, "WHERE action_token_hash = ?", hash)
		if err != nil || delivery == nil {
			if err != nil {
				return err
			}
			return unknown
		}
		if delivery.ActionUsedAt != nil {
			done, err := db.Find[row.TaskCompletion](c.DB, "WHERE id = ?", delivery.ActionCompletionID)
			if err != nil {
				return err
			}
			if done == nil || done.RevokedAt != nil {
				return actionGone("This action has already been used")
			}
			out = contract.NotificationActionResult{TaskID: done.TaskID, CompletionID: done.ID, Replayed: true}
			return nil
		}
		if delivery.ActionExpiresAt == nil || int64(*delivery.ActionExpiresAt) <= c.Now {
			return actionGone("This action has expired")
		}
		notification, err := db.Get[row.Notification](c.DB, delivery.NotificationID)
		if err != nil {
			return err
		}
		if notification == nil || filled(notification.TaskID) == nil || filled(notification.UserID) == nil {
			return actionGone("This notification has no task to complete")
		}
		taskID := *notification.TaskID
		task, err := db.Get[row.Task](c.DB, taskID)
		if err != nil {
			return err
		}
		if task == nil || task.ArchivedAt != nil {
			return actionGone("The task no longer exists")
		}
		state, err := db.Find[row.TaskState](c.DB, "WHERE task_id = ?", taskID)
		if err != nil {
			return err
		}
		occurrence := filled(delivery.OccurrenceKey)
		if occurrence != nil && (state == nil || state.OccurrenceKey != *occurrence) {
			return actionGone("This has already been dealt with")
		}
		// The person who tapped, not the program that passed it on.
		tapped := db.Origin{UserID: notification.UserID, Source: contract.ActivitySourceNotification}
		if c.DB.Origin != nil {
			tapped.Batch = c.DB.Origin.Batch
		}
		c.DB.Origin = &tapped
		completion, _, replayed, err := CompleteTask(c, taskID, CompleteInput{
			Kind: contract.CompletionKindDone, Source: contract.CompletionSourceNotification, UserID: notification.UserID,
			OccurrenceKey: occurrence, IdempotencyKey: ptr("notification:" + hash),
		})
		if err != nil {
			return err
		}
		out = contract.NotificationActionResult{TaskID: taskID, CompletionID: completion.ID, Replayed: replayed}
		_, err = db.Update[row.NotificationDelivery](c.DB,
			db.Set{"action_used_at": c.Instant(), "action_completion_id": completion.ID},
			"WHERE action_token_hash = ? AND action_used_at IS NULL", hash)
		return err
	})
	return out, err
}
