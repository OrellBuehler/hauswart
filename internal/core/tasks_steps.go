package core

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/row"
)

const stepOwner = "task_step"

// storedStepsSource is where the steps come from, as the task row stores it.
type storedStepsSource struct {
	Label        *string `json:"label"`
	URL          *string `json:"url"`
	AttachmentID *string `json:"attachmentId"`
	Page         *int64  `json:"page"`
}

// resolveStepsSource is the source as a reader sees it: a file that no longer exists drops out of it, and when nothing
// else is left there is no source at all.
func resolveStepsSource(c *app.Ctx, stored *contract.StepsSource) (*contract.StepsSource, error) {
	if stored == nil {
		return nil, nil
	}
	out := &contract.StepsSource{Label: stored.Label, URL: stored.URL}
	if id := filled(stored.AttachmentID); id != nil {
		file, err := findAttachment(c, *id)
		if err != nil {
			return nil, err
		}
		if file != nil {
			out.AttachmentID, out.Page = &file.ID, stored.Page
			out.Attachment = &contract.StepsSourceAttachment{
				ID: file.ID, Filename: file.Filename, Mime: file.Mime, URL: "/api/v1/attachments/" + file.ID + "/content",
			}
		}
	}
	if out.Label == nil && out.URL == nil && out.AttachmentID == nil {
		return nil, nil
	}
	return out, nil
}

// listSteps are the steps of a task in order, each with its pictures.
func listSteps(c *app.Ctx, taskID string) ([]contract.TaskStep, error) {
	found, err := db.List[row.TaskStep](c.DB, "WHERE task_id = ? ORDER BY position, created_at, rowid", taskID)
	if err != nil || len(found) == 0 {
		return []contract.TaskStep{}, err
	}
	pictures, err := db.List[row.Attachment](c.DB, "WHERE owner_type = ? AND owner_id IN (?) ORDER BY created_at, rowid",
		stepOwner, db.In(mapSlice(found, func(s row.TaskStep) string { return s.ID })))
	if err != nil {
		return nil, err
	}
	images := map[string][]contract.Attachment{}
	for _, p := range pictures {
		images[p.OwnerID] = append(images[p.OwnerID], wireAttachment(p))
	}
	return mapSlice(found, func(s row.TaskStep) contract.TaskStep {
		out := wire[contract.TaskStep](s, "Images")
		if out.Images = images[s.ID]; out.Images == nil {
			out.Images = []contract.Attachment{}
		}
		return out
	}), nil
}

// TaskSteps are the steps of a task and where they come from.
func TaskSteps(c *app.Ctx, taskID string) (out contract.TaskSteps, err error) {
	task, err := db.Get[row.Task](c.DB, taskID)
	if err != nil || task == nil {
		return out, orNotFound(err, "Task")
	}
	if out.Steps, err = listSteps(c, taskID); err != nil {
		return out, err
	}
	out.StepCount = int64(len(out.Steps))
	out.StepsSource, err = resolveStepsSource(c, task.StepsSource)
	return out, err
}

// ReplaceTaskSteps replaces the steps with the list given. A step with the id of one of this task's steps keeps it (its
// pictures and creation time stay); one that is left out is deleted with its pictures. A source left out keeps the source.
// The task itself is not touched: it is not evaluated again and its updatedAt (which the calendar feeds read) stays.
func ReplaceTaskSteps(c *app.Ctx, taskID string, in contract.PutTaskStepsRequest) (out contract.TaskSteps, err error) {
	var removed []row.Attachment
	err = c.Tx(func() error {
		task, err := db.Get[row.Task](c.DB, taskID)
		if err != nil || task == nil {
			return orNotFound(err, "Task")
		}
		var source *storedStepsSource
		if s := in.Source.V; s != nil {
			if id := s.AttachmentID.V; id != nil {
				if file, err := findAttachment(c, *id); err != nil || file == nil {
					if err != nil {
						return err
					}
					return app.InvalidField("source", "attachmentId: no such attachment")
				}
			}
			source = &storedStepsSource{s.Label.V, s.URL.V, s.AttachmentID.V, s.Page.V}
		}
		steps, err := db.List[row.TaskStep](c.DB, "WHERE task_id = ?", taskID)
		if err != nil {
			return err
		}
		current := byID(steps, func(s row.TaskStep) string { return s.ID })
		var kept []string
		for _, step := range in.Steps {
			if step.ID == nil {
				continue
			}
			if _, ok := current[*step.ID]; !ok {
				return app.InvalidField("steps", "Step "+*step.ID+" is not a step of this task")
			}
			kept = append(kept, *step.ID)
		}
		var gone []string
		for _, s := range steps {
			if !slices.Contains(kept, s.ID) {
				gone = append(gone, s.ID)
			}
		}
		if _, err := db.Delete[row.TaskStep](c.DB, "WHERE id IN (?)", db.In(gone)); err != nil {
			return err
		}
		for position, step := range in.Steps {
			set := db.Set{"position": position, "title": step.Title, "body": step.Body, "updated_at": c.Instant()}
			if step.ID == nil {
				set["task_id"], set["created_at"] = taskID, c.Instant()
				_, err = db.Insert[row.TaskStep](c.DB, set)
			} else if old := current[*step.ID]; old.Position != int64(position) || old.Title != step.Title || old.Body != step.Body {
				_, err = db.Update[row.TaskStep](c.DB, set, "WHERE id = ?", old.ID)
			}
			if err != nil {
				return err
			}
		}
		if in.Source.Set {
			if _, err := db.Update[row.Task](c.DB, db.Set{"steps_source": source, "updated_at": task.UpdatedAt},
				"WHERE id = ?", taskID); err != nil {
				return err
			}
		}
		removed, err = deleteOwnedAttachmentRows(c, stepOwner, gone)
		return err
	})
	if err != nil {
		return out, err
	}
	if err := releaseAttachments(c, removed); err != nil {
		return out, err
	}
	return TaskSteps(c, taskID)
}
