package core

import (
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/i18n"
)

var (
	calendarDateRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	// The medium date of en-GB.
	months = [...]string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"}
)

// taskStages are about one occurrence of a task: they offer a "done" button, and the next one replaces the last.
var taskStages = []string{"prep", "due_soon", "due", "overdue"}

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

// messageText is empty for a message key this version does not know.
func messageText(titleKey string, params map[string]any, locale string) string {
	if !i18n.Has(titleKey) {
		return ""
	}
	params = maps.Clone(params)
	if date, ok := params["date"].(string); ok {
		params["date"] = localizedDate(date, locale)
	}
	return i18n.T(locale, titleKey, params)
}

// PushText is the title and text of a notification outside the app, in the recipient's language, rendered from the
// stored message key and parameters.
func PushText(n DeliverableNotification, locale string) (title, message string) {
	key := "push_title_" + n.Kind
	if !i18n.Has(key) {
		key = "push_title_info"
	}
	return i18n.T(locale, key), messageText(n.TitleKey, n.Params, locale)
}

// Message keys the mobile apps up to 1.3.0 have no text for. A new key belongs here too.
var keysNewerThanApps = []string{contract.NotificationTitleKeyNotificationDefect}

// WithTextForApps carries the finished text under notification_info, which every released app can show, when the message
// key is newer than they are.
func WithTextForApps(n contract.Notification, locale string) contract.Notification {
	if slices.Contains(keysNewerThanApps, n.TitleKey) {
		n.TitleKey, n.Params = contract.NotificationTitleKeyNotificationInfo,
			map[string]any{"message": messageText(n.TitleKey, n.Params, locale)}
	}
	return n
}

// PushPath is where a notification leads; the start page when it has nowhere (or an unsafe one).
func PushPath(path *string) string {
	if path != nil && strings.HasPrefix(*path, "/") && !strings.HasPrefix(*path, "//") {
		return *path
	}
	return "/"
}

// PushTag is the tag that makes a newer notification about the same thing replace the old one. A comment on a task is
// another thing than its reminder.
func PushTag(n DeliverableNotification) string {
	if n.TaskID != nil && *n.TaskID != "" && slices.Contains(taskStages, n.Kind) {
		return "hw-task-" + *n.TaskID
	}
	return "hw-n-" + n.ID
}
