package core

import (
	"context"
	"slices"
	"strconv"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/logs"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

type reactiveHint struct {
	ID, AssetID, AssetName, Title string
	TaskID                        *string
	Reaction                      contract.SignalReaction
}

func reactiveHints(c *app.Ctx) (map[string]reactiveHint, []string, error) {
	type stored struct {
		ID, AssetID, AssetName, Title string
		TaskID                        *string
		Reaction                      string
	}
	rows, err := db.Query[stored](c.DB, "SELECT h.id, h.asset_id, a.name, h.title, h.task_id, h.reaction FROM asset_hints h"+
		" JOIN assets a ON a.id = h.asset_id WHERE h.reaction IS NOT NULL AND a.archived_at IS NULL")
	out, order := map[string]reactiveHint{}, []string{}
	for _, r := range rows {
		reaction, err := schema.Stored[contract.SignalReaction](contract.SignalReactionSchema, []byte(r.Reaction), "hint reaction")
		if err != nil {
			logs.Error("signals.reaction_invalid", err, "hintId", r.ID)
			continue
		}
		out[r.ID] = reactiveHint{r.ID, r.AssetID, r.AssetName, r.Title, r.TaskID, reaction}
		order = append(order, r.ID)
	}
	return out, order, err
}

// scheduleReactions turns transitions into pending reactions: a hint whose signal just reached toState (from fromState when
// given) fires after delayMinutes, once per hint and transition. When the signal leaves toState before that, the reaction is
// cancelled (the door was closed again). The first sight of a signal is not a transition.
func scheduleReactions(c *app.Ctx, changes []SignalChange) (scheduled int64, err error) {
	moved := slices.DeleteFunc(slices.Clone(changes), func(change SignalChange) bool { return change.Prev == nil })
	if len(moved) == 0 {
		return 0, nil
	}
	err = c.Tx(func() error {
		hints, order, err := reactiveHints(c)
		if err != nil {
			return err
		}
		for _, id := range order {
			reaction := hints[id].Reaction
			for _, change := range moved {
				if change.Key != reaction.EntityID {
					continue
				}
				prev := change.Prev
				arrived := sameState(change.Next.Text, reaction.ToState) && !sameState(prev.Text, reaction.ToState) &&
					(reaction.FromState == nil || sameState(prev.Text, *reaction.FromState))
				switch {
				case arrived:
					made, err := db.InsertOr[row.PendingReaction](c.DB, db.Set{
						"hint_id": id, "entity_id": reaction.EntityID,
						"transition_key": reaction.EntityID + ":" + strconv.FormatInt(change.Next.ChangedAt, 10),
						"fire_at":        c.Now + or(reaction.DelayMinutes, 0)*60_000,
					}, "ON CONFLICT DO NOTHING")
					if err != nil {
						return err
					}
					if made != nil {
						scheduled++
					}
				case !sameState(change.Next.Text, reaction.ToState):
					if _, err := db.Update[row.PendingReaction](c.DB, db.Set{"status": "cancelled"},
						"WHERE hint_id = ? AND entity_id = ? AND status = 'pending'", id, reaction.EntityID); err != nil {
						return err
					}
				}
			}
		}
		return nil
	})
	return scheduled, err
}

func reactionRecipients(c *app.Ctx, hint reactiveHint) ([]Recipient, error) {
	everyone, err := db.Query[Recipient](c.DB, "SELECT id, locale FROM users")
	if err != nil {
		return nil, err
	}
	only := func(ids []string) []Recipient {
		return slices.DeleteFunc(slices.Clone(everyone), func(r Recipient) bool { return !slices.Contains(ids, r.ID) })
	}
	switch notify := hint.Reaction.Notify.(type) {
	case []any:
		var ids []string
		for _, v := range notify {
			id, _ := v.(string)
			ids = append(ids, id)
		}
		return only(ids), nil
	case string:
		if notify == "assignee" && filled(hint.TaskID) != nil {
			state, err := db.Find[row.TaskState](c.DB, "WHERE task_id = ?", *hint.TaskID)
			if err != nil {
				return nil, err
			}
			if state != nil {
				if named := only(state.CurrentAssigneeUserIDs); len(named) > 0 {
					return named, nil
				}
			}
		}
	}
	return everyone, nil
}

// processDueReactions fires the reactions that are due: a notification of kind hint per recipient. One whose hint is gone,
// whose asset was archived or whose signal left toState is cancelled. A reaction counts as sent before it is delivered, so a
// crash loses at most one push and never repeats one.
func processDueReactions(ctx context.Context, c *app.Ctx) (sent, cancelled int64, err error) {
	due, err := db.List[row.PendingReaction](c.DB, "WHERE status = 'pending' AND fire_at <= ?", c.Now)
	if err != nil || len(due) == 0 {
		return 0, 0, err
	}
	hints, _, err := reactiveHints(c)
	if err != nil {
		return 0, 0, err
	}
	signals, err := db.List[row.Signal](c.DB, "WHERE key IN (?)",
		db.In(mapSlice(due, func(r row.PendingReaction) string { return r.EntityID })))
	if err != nil {
		return 0, 0, err
	}
	current := map[string]*string{}
	for _, s := range signals {
		current[s.Key] = s.Text
	}
	for _, reaction := range due {
		hint, ok := hints[reaction.HintID]
		status := "cancelled"
		if ok && hint.Reaction.EntityID == reaction.EntityID && sameState(current[reaction.EntityID], hint.Reaction.ToState) {
			status = "sent"
		}
		if _, err := db.Update[row.PendingReaction](c.DB, db.Set{"status": status},
			"WHERE id = ? AND status = 'pending'", reaction.ID); err != nil {
			return sent, cancelled, err
		}
		if status == "cancelled" {
			cancelled++
			continue
		}
		sent++
		people, err := reactionRecipients(c, hint)
		if err != nil {
			return sent, cancelled, err
		}
		for _, person := range people {
			if _, err := notifyPerson(ctx, c, NewNotification{
				UserID: &person.ID, Kind: contract.NotificationKindHint, DedupeKey: "hint:" + reaction.ID + ":" + person.ID,
				TitleKey: contract.NotificationTitleKeyNotificationHint,
				Params:   map[string]any{"asset": hint.AssetName, "title": hint.Title}, URL: ptr("/assets/" + hint.AssetID),
			}, person); err != nil {
				return sent, cancelled, err
			}
		}
	}
	return sent, cancelled, nil
}
