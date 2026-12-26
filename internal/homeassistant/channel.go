package homeassistant

import (
	"context"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/core"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/i18n"
)

var (
	calendarDateRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	actionTokenRe  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	// The medium date of en-GB.
	months = [...]string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"}
)

var titles = []string{"prep", "due_soon", "due", "overdue", "digest", "hint", "comment", "info", "receipt", "budget"}

var interruption = map[string]string{
	"overdue": "time-sensitive", "due": "active", "due_soon": "active", "prep": "active", "hint": "active",
	"comment": "passive", "digest": "passive", "info": "passive", "receipt": "passive", "budget": "active",
}

// localizedDate writes a date parameter the way the recipient reads dates.
func localizedDate(date, locale string) string {
	if !calendarDateRe.MatchString(date) || !dates.IsValid(date) {
		return "–"
	}
	year, month, day := dates.Parse(date)
	if locale == "en" {
		return fmt.Sprintf("%d %s %d", day, months[month-1], year)
	}
	return fmt.Sprintf("%02d.%02d.%d", day, month, year)
}

// linkTo is an absolute link into the app when its public address is known, else the bare path.
func linkTo(appURL string, path *string) string {
	target := "/"
	if path != nil && strings.HasPrefix(*path, "/") && !strings.HasPrefix(*path, "//") {
		target = *path
	}
	return appURL + target
}

// tagOf is the tag that makes a newer notification about the same thing replace the old one.
func tagOf(n core.DeliverableNotification) string {
	if n.TaskID != nil && *n.TaskID != "" {
		return "hw-task-" + *n.TaskID
	}
	return "hw-n-" + n.ID
}

// renderPush is the service data for notify.<target>: title and text in the recipient's language, a link into the app,
// one tag per task and a "done" button per action the core made (posted back to the app by Home Assistant).
func renderPush(n core.DeliverableNotification, locale, appURL string, actions []core.ChannelAction) (pushPayload, error) {
	params := maps.Clone(n.Params)
	if date, ok := params["date"].(string); ok {
		params["date"] = localizedDate(date, locale)
	}
	message := ""
	if i18n.Has(n.TitleKey) {
		message = i18n.T(locale, n.TitleKey, params)
	}
	kind := n.Kind
	if !slices.Contains(titles, kind) {
		kind = "info"
	}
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
	return actionableNotification(notificationInput{Title: i18n.T(locale, "push_title_"+kind), Message: message,
		URL: linkTo(appURL, n.URL), Tag: tagOf(n), Actions: buttons, InterruptionLevel: &level})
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
