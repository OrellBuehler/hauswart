package homeassistant

import (
	"context"
	"regexp"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/i18n"
)

var actionTokenRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

var interruption = map[string]string{
	"overdue": "time-sensitive", "due": "active", "due_soon": "active", "prep": "active", "hint": "active",
	"comment": "passive", "digest": "passive", "info": "passive", "receipt": "passive", "budget": "active", "defect": "active",
}

// renderPush is the service data for notify.<target>: title and text in the recipient's language, a link into the app,
// one tag per task and a "done" button per action the core made (posted back to the app by Home Assistant).
func renderPush(n core.DeliverableNotification, locale, appURL string, actions []core.ChannelAction) (pushPayload, error) {
	title, message := core.PushText(n, locale)
	level, ok := interruption[n.Kind]
	if !ok {
		level = "active"
	}
	var buttons []pushAction
	for _, a := range actions {
		if a.Kind != "complete" {
			continue
		}
		if !actionTokenRe.MatchString(a.ID) {
			return pushPayload{}, inputError("action token is not valid")
		}
		buttons = append(buttons, pushAction{core.ActionDonePrefix + a.ID, i18n.T(locale, "push_action_done")})
	}
	// An absolute link into the app when its public address is known, else the bare path.
	return actionableNotification(notificationInput{Title: title, Message: message, URL: appURL + core.PushPath(n.URL),
		Tag: core.PushTag(n), Actions: buttons, InterruptionLevel: &level})
}

// channel pushes notifications to the notify services the recipient chose. Without a connection, or without targets, it
// does nothing. A failing target is reported with a short code and does not stop the others. The core decided before
// whether and when to push.
type channel struct{}

func (channel) Deliver(ctx context.Context, c *app.Ctx, n core.DeliverableNotification, to core.Recipient,
	actions []core.ChannelAction, targets []string,
) ([]core.DeliveryOutcome, error) {
	conn, err := householdConnection(c)
	if err != nil || conn == nil {
		return nil, err
	}
	wanted, err := core.EnabledTargets(c, to.ID, contract.NotificationTargetChannelHANotify)
	if err != nil {
		return nil, err
	}
	if targets != nil {
		wanted = slices.DeleteFunc(wanted, func(t string) bool { return !slices.Contains(targets, t) })
	}
	if len(wanted) == 0 {
		return nil, nil
	}
	resolved, err := core.ResolveConnection(c, *conn)
	if err != nil {
		return nil, err
	}
	h, err := clientFor(resolved)
	if err != nil {
		return nil, err
	}
	payload, err := renderPush(n, to.Locale, appURLOf(resolved.Config), actions)
	if err != nil {
		return nil, err
	}
	out := []core.DeliveryOutcome{}
	for _, target := range wanted {
		outcome := core.DeliveryOutcome{Status: "sent", Target: target}
		if err := h.sendNotification(ctx, target, payload); err != nil {
			outcome.Status, outcome.Error = "failed", errorCode(err)
		}
		out = append(out, outcome)
	}
	return out, nil
}
