package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
)

// checkCompletionLog refuses a service log request a completion could not be written with.
func checkCompletionLog(c *app.Ctx, assetID *string, in contract.CompletionServiceLog) error {
	panic("not ported: service-log/service-log.ts")
}

func logCompletion(c *app.Ctx, completionID, assetID, title string, in contract.CompletionServiceLog, completedDate string,
	createdBy *string) (contract.ServiceLogEntry, error) {
	panic("not ported: service-log/service-log.ts")
}

// entryOfCompletion is nil when the completion wrote none.
func entryOfCompletion(c *app.Ctx, completionID string) (*contract.ServiceLogEntry, error) {
	panic("not ported: service-log/service-log.ts")
}
