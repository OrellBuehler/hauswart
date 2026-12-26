package core

import (
	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/engine"
	"github.com/orellbuehler/hauswart/internal/row"
)

// OrderNow are the parts to order now: for every active task with linked parts, what it needs plus the minimum stock
// against what is there or on order, once today has reached the due date minus the part's lead time.
func OrderNow(c *app.Ctx) ([]contract.OrderNowItem, error) {
	type linked struct {
		TaskID, Title string
		State         row.TaskState
		Part          row.Part
		Qty           int64
	}
	rows, err := db.Query[linked](c.DB, "SELECT t.id, t.title, "+row.TaskStateTable.Cols("s")+", "+row.PartTable.Cols("p")+
		", tp.qty FROM task_parts tp JOIN tasks t ON t.id = tp.task_id JOIN task_state s ON s.task_id = t.id"+
		" JOIN parts p ON p.id = tp.part_id WHERE t.archived_at IS NULL AND p.archived_at IS NULL")
	if err != nil {
		return nil, err
	}
	var tasks []engine.OrderTask
	at, titles, parts := map[string]int{}, map[string]string{}, map[string]row.Part{}
	for _, r := range rows {
		i, ok := at[r.TaskID]
		if !ok {
			due, err := stateToDue(r.State)
			if err != nil {
				return nil, err
			}
			i = len(tasks)
			tasks, at[r.TaskID], titles[r.TaskID] = append(tasks, engine.OrderTask{TaskID: r.TaskID, Due: due}), i, r.Title
		}
		parts[r.Part.ID] = r.Part
		tasks[i].Parts = append(tasks[i].Parts, engine.OrderPart{ID: r.Part.ID, Stock: r.Part.StockCount + r.Part.OrderedQty,
			MinStock: r.Part.MinStock, LeadTimeDays: r.Part.LeadTimeDays, Qty: &r.Qty})
	}
	return mapSlice(engine.OrderNow(tasks, c.Today), func(o engine.OrderItem) contract.OrderNowItem {
		p := parts[o.PartID]
		return contract.OrderNowItem{
			ID: o.TaskID + ":" + o.PartID, Title: p.Name, Date: o.OrderBy, TaskID: o.TaskID, TaskTitle: titles[o.TaskID],
			PartID: o.PartID, PartName: p.Name, Quantity: o.Quantity, NeededBy: o.NeededBy, OrderBy: o.OrderBy, Late: o.Late,
			StockCount: p.StockCount, Supplier: p.Supplier, ShopURL: p.ShopURL, UnitPriceMinor: p.UnitPriceMinor,
			Currency: p.Currency,
		}
	}), nil
}
