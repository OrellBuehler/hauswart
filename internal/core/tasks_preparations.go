package core

import (
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// preparationsForTasks is what to do before each task, by task id, relative to the occurrence its state shows.
func preparationsForTasks(c *app.Ctx, states map[string]row.TaskState) (map[string][]contract.Preparation, error) {
	out := map[string][]contract.Preparation{}
	if len(states) == 0 {
		return out, nil
	}
	ids := make([]string, 0, len(states))
	for id := range states {
		ids = append(ids, id)
	}
	type joined struct {
		row.TaskPreparation
		PartStock *int64
	}
	found, err := db.Query[joined](c.DB, "SELECT "+row.TaskPreparationTable.Cols("p")+", parts.stock_count"+
		" FROM task_preparations p LEFT JOIN parts ON parts.id = p.part_id WHERE p.task_id IN (?)"+
		" ORDER BY p.sort_order, p.created_at, p.id", db.In(ids))
	if err != nil || len(found) == 0 {
		return out, err
	}
	ticked, err := db.List[row.TaskPrepCompletion](c.DB, "WHERE prep_id IN (?)",
		db.In(mapSlice(found, func(p joined) string { return p.ID })))
	if err != nil {
		return nil, err
	}
	completed := map[string][]string{}
	for _, t := range ticked {
		completed[t.PrepID] = append(completed[t.PrepID], t.OccurrenceKey)
	}
	preps := make([]contract.Preparation, len(found))
	var entities []string
	for i, p := range found {
		preps[i] = wire[contract.Preparation](p, "LeadValue", "State")
		if len(p.LeadValue) > 0 {
			value, err := schema.Stored[contract.LeadValue](contract.LeadValueSchema, p.LeadValue, "preparation lead value")
			if err != nil {
				return nil, err
			}
			preps[i].LeadValue = &value
			entities = append(entities, value.EntityID)
		}
	}
	slices.Sort(entities)
	data, err := loadSignals(c, SignalNeeds{EntityIDs: slices.Compact(entities)})
	if err != nil {
		return nil, err
	}
	for i, p := range preps {
		due, err := stateToDue(states[p.TaskID])
		if err != nil {
			return nil, err
		}
		p.State = engine.PrepState(due, engine.Prep{
			LeadDays: p.LeadDays, LeadValue: p.LeadValue, Kind: p.Kind, PartStock: found[i].PartStock, Qty: &p.Qty,
		}, completed[p.ID], data.signals, c.Today)
		out[p.TaskID] = append(out[p.TaskID], p)
	}
	return out, nil
}

// taskStateRow is the state of a task, evaluated when there is none yet.
func taskStateRow(c *app.Ctx, id string) (*row.TaskState, error) {
	find := func() (*row.TaskState, error) { return db.Find[row.TaskState](c.DB, "WHERE task_id = ?", id) }
	if state, err := find(); err != nil || state != nil {
		return state, err
	}
	if err := assertExists[row.Task](c, id, "Task"); err != nil {
		return nil, err
	}
	if _, err := evaluateTask(c, id); err != nil {
		return nil, err
	}
	return find()
}

func ListPreparations(c *app.Ctx, taskID string) ([]contract.Preparation, error) {
	state, err := taskStateRow(c, taskID)
	if err != nil || state == nil {
		return []contract.Preparation{}, err
	}
	all, err := preparationsForTasks(c, map[string]row.TaskState{taskID: *state})
	if list := all[taskID]; list != nil {
		return list, err
	}
	return []contract.Preparation{}, err
}

func preparationOf(c *app.Ctx, taskID, id string) (contract.Preparation, error) {
	list, err := ListPreparations(c, taskID)
	i := slices.IndexFunc(list, func(p contract.Preparation) bool { return p.ID == id })
	if err != nil || i < 0 {
		return contract.Preparation{}, orNotFound(err, "Preparation")
	}
	return list[i], nil
}

func assertPreparation(c *app.Ctx, taskID, id string) error {
	n, err := db.Count[row.TaskPreparation](c.DB, "WHERE id = ? AND task_id = ?", id, taskID)
	if err != nil || n == 0 {
		return orNotFound(err, "Preparation")
	}
	return nil
}

func referPart(c *app.Ctx, id *string) error {
	return refer[row.Part](c, id, "partId", "Part does not exist")
}

func createPreparation(c *app.Ctx, taskID string, in contract.CreatePreparationRequest) (contract.Preparation, error) {
	var id string
	err := c.Tx(func() error {
		if err := assertExists[row.Task](c, taskID, "Task"); err != nil {
			return err
		}
		if err := referPart(c, in.PartID.V); err != nil {
			return err
		}
		set := db.From(in)
		set["task_id"], set["sort_order"] = taskID, or(in.SortOrder, 0)
		p, err := db.Insert[row.TaskPreparation](c.DB, set)
		if err != nil || in.LeadValue.V == nil {
			id = p.ID
			return err
		}
		id = p.ID
		return signalNeedsChanged(c)
	})
	if err != nil {
		return contract.Preparation{}, err
	}
	return preparationOf(c, taskID, id)
}

func CreatePreparation(c *app.Ctx, taskID string, in contract.CreatePreparationRequest) (contract.Preparation, error) {
	return createPreparation(c, taskID, in)
}

func UpdatePreparation(c *app.Ctx, taskID, id string, patch contract.UpdatePreparationRequest) (contract.Preparation, error) {
	err := c.Tx(func() error {
		if err := assertPreparation(c, taskID, id); err != nil {
			return err
		}
		if err := referPart(c, patch.PartID.V); err != nil {
			return err
		}
		if _, err := db.Update[row.TaskPreparation](c.DB, db.From(patch), "WHERE id = ?", id); err != nil || patch.LeadValue.V == nil {
			return err
		}
		return signalNeedsChanged(c)
	})
	if err != nil {
		return contract.Preparation{}, err
	}
	return preparationOf(c, taskID, id)
}

func DeletePreparation(c *app.Ctx, taskID, id string) error {
	n, err := db.Delete[row.TaskPreparation](c.DB, "WHERE id = ? AND task_id = ?", id, taskID)
	if err != nil || n == 0 {
		return orNotFound(err, "Preparation")
	}
	return nil
}

// completePreparation ticks a preparation off for an occurrence, by default the one the task shows. The first tick stays.
func completePreparation(c *app.Ctx, taskID, id string, userID, occurrenceKey *string) (contract.Preparation, error) {
	err := c.Tx(func() error {
		if err := assertPreparation(c, taskID, id); err != nil {
			return err
		}
		state, err := taskStateRow(c, taskID)
		if err != nil {
			return err
		}
		if occurrenceKey == nil && state != nil {
			occurrenceKey = &state.OccurrenceKey
		}
		if filled(occurrenceKey) == nil {
			return app.NotFound("Occurrence")
		}
		_, err = db.InsertOr[row.TaskPrepCompletion](c.DB, db.Set{
			"prep_id": id, "occurrence_key": *occurrenceKey, "user_id": userID, "completed_at": c.Instant(),
		}, "ON CONFLICT DO NOTHING")
		return err
	})
	if err != nil {
		return contract.Preparation{}, err
	}
	return preparationOf(c, taskID, id)
}

// CompletePreparation is the caller ticking a preparation off.
func CompletePreparation(c *app.Ctx, taskID, id string, in contract.CompletePreparationRequest) (contract.Preparation, error) {
	return completePreparation(c, taskID, id, c.UserID(), in.OccurrenceKey)
}
