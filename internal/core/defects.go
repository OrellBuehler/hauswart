package core

import (
	"cmp"
	"fmt"
	"net/http"
	"slices"

	"github.com/orellbuehler/hauswart/internal/app"
	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/dates"
	"github.com/orellbuehler/hauswart/internal/db"
	"github.com/orellbuehler/hauswart/internal/i18n"
	"github.com/orellbuehler/hauswart/internal/row"
	"github.com/orellbuehler/hauswart/internal/schema"
)

// Which status a defect can get from which; fixed and rejected ones are reopened first.
var defectTransitions = map[string][]string{
	contract.DefectStatusOpen: {contract.DefectStatusReported, contract.DefectStatusInProgress,
		contract.DefectStatusFixed, contract.DefectStatusRejected},
	contract.DefectStatusReported: {contract.DefectStatusOpen, contract.DefectStatusInProgress,
		contract.DefectStatusFixed, contract.DefectStatusRejected},
	contract.DefectStatusInProgress: {contract.DefectStatusOpen, contract.DefectStatusReported,
		contract.DefectStatusFixed, contract.DefectStatusRejected},
	contract.DefectStatusFixed:    {contract.DefectStatusOpen},
	contract.DefectStatusRejected: {contract.DefectStatusOpen},
}

func activeDefect(status string) bool { return slices.Contains(contract.ActiveDefectStatuses, status) }

type joinedDefect struct {
	row.Defect
	RoomName       *string
	AssetName      *string
	ContactName    *string
	ReminderTaskID *string
	CommentCount   int64
	CostTotal      int64
	CostCount      int64
}

// queryDefects reads defects with what the API shows of them; ids narrows the costs of group books to these.
func queryDefects(c *app.Ctx, ids []string, rest string, args ...any) ([]contract.Defect, error) {
	groupCosts, err := groupBookCostsOf(c, "defect_id", ids)
	if err != nil {
		return nil, err
	}
	joined, err := db.Query[joinedDefect](c.DB, "SELECT "+row.DefectTable.Cols("d")+`, r.name, a.name, k.name,
		(SELECT id FROM tasks WHERE tasks.external_source = 'defect' AND tasks.external_ref = d.id AND tasks.archived_at IS NULL), `+
		commentCount("defect", "d.id")+", "+costsOfSQL("defect_id", "d.id")+`
		FROM defects d LEFT JOIN rooms r ON r.id = d.room_id LEFT JOIN assets a ON a.id = d.asset_id
		LEFT JOIN contacts k ON k.id = d.responsible_contact_id `+rest, args...)
	if err != nil {
		return nil, err
	}
	return mapSlice(joined, func(j joinedDefect) contract.Defect {
		d := wire[contract.Defect](j.Defect, "DescriptionHTML", "ResolutionHTML", "RoomName", "AssetName",
			"ResponsibleContactName", "ReminderTaskID", "CommentCount", "Costs")
		d.RoomName, d.AssetName, d.ResponsibleContactName = j.RoomName, j.AssetName, j.ContactName
		d.ReminderTaskID, d.CommentCount = j.ReminderTaskID, j.CommentCount
		d.Costs = contract.CostsOf{TotalMinor: j.CostTotal + groupCosts[j.ID], Count: j.CostCount}
		return d
	}), nil
}

// compareDefects: those that need attention first, by deadline (none last), then by number.
func compareDefects(a, b contract.Defect) int {
	rank := func(d contract.Defect) int {
		if activeDefect(d.Status) {
			return 0
		}
		return 1
	}
	return cmp.Or(
		rank(a)-rank(b),
		cmp.Compare(or(a.DeadlineDate, "9999-12-31"), or(b.DeadlineDate, "9999-12-31")),
		cmp.Compare(a.Number, b.Number),
	)
}

// selectAllDefects is every defect that fits the filter, sorted; the cursor and limit of the filter are not looked at.
func selectAllDefects(c *app.Ctx, q contract.ListDefectsQuery) ([]contract.Defect, error) {
	var f db.Filter
	if status := filled(q.Status); status != nil {
		f.Add("d.status = ?", *status)
	}
	if q.Active != nil && *q.Active {
		f.Add("d.status IN (?)", db.In(contract.ActiveDefectStatuses))
	}
	if severity := filled(q.Severity); severity != nil {
		f.Add("d.severity = ?", *severity)
	}
	if room := filled(q.RoomID); room != nil {
		f.Add("d.room_id = ?", *room)
	}
	if asset := filled(q.AssetID); asset != nil {
		f.Add("d.asset_id = ?", *asset)
	}
	if text := filled(q.Q); text != nil {
		p := likePattern(*text)
		f.Add(`lower(d.title) LIKE ? ESCAPE '\' OR lower(d.description_md) LIKE ? ESCAPE '\' OR lower(d.location_detail) LIKE ? ESCAPE '\'`, p, p, p)
	}
	all, err := queryDefects(c, nil, f.Where(), f.Args...)
	slices.SortFunc(all, compareDefects)
	return all, err
}

func ListDefects(c *app.Ctx, q contract.ListDefectsQuery) (contract.Page[contract.Defect], error) {
	all, err := selectAllDefects(c, q)
	if err != nil {
		return contract.Page[contract.Defect]{}, err
	}
	return app.Paginate(all, q.Cursor, q.Limit)
}

// GetDefect is a defect without the HTML of its texts.
func GetDefect(c *app.Ctx, id string) (contract.Defect, error) {
	found, err := queryDefects(c, []string{id}, "WHERE d.id = ?", id)
	if err != nil || len(found) == 0 {
		return contract.Defect{}, orNotFound(err, "Defect")
	}
	return found[0], nil
}

const selectDefectEvents = `SELECT e.id, e.defect_id, e.at, e.user_id, coalesce(u.display_name, u.username) user_name,
	e.type, e.from_status, e.to_status, e.body_md, e.external_ref
	FROM defect_events e LEFT JOIN users u ON u.id = e.user_id `

func defectEventsOf(c *app.Ctx, defectID string) ([]contract.DefectEvent, error) {
	return db.Query[contract.DefectEvent](c.DB, selectDefectEvents+"WHERE e.defect_id = ? ORDER BY e.at, e.rowid", defectID)
}

func getDefectDetail(c *app.Ctx, id string) (out contract.DefectDetail, err error) {
	if out.Defect, err = GetDefect(c, id); err != nil {
		return out, err
	}
	out.Events, err = defectEventsOf(c, id)
	return out, err
}

func withDefectHTML(d contract.Defect) contract.Defect {
	d.DescriptionHTML, d.ResolutionHTML = noteHTML(&d.DescriptionMd), noteHTML(&d.ResolutionMd)
	return d
}

func GetDefectDetail(c *app.Ctx, id string) (contract.DefectDetail, error) {
	out, err := getDefectDetail(c, id)
	if err == nil {
		out.Defect = withDefectHTML(out.Defect)
	}
	return out, err
}

func assertDefectRefs(c *app.Ctx, roomID, assetID, contactID *string) error {
	if err := refer[row.Room](c, roomID, "roomId", "Room does not exist"); err != nil {
		return err
	}
	if err := refer[row.Asset](c, assetID, "assetId", "Asset does not exist"); err != nil {
		return err
	}
	return refer[row.Contact](c, contactID, "responsibleContactId", "Contact does not exist")
}

// handoverDeadline is the handover date plus the household's defect deadline months; nil without a handover date.
func handoverDeadline(c *app.Ctx) (*string, error) {
	h, err := GetHousehold(c)
	if err != nil || filled(h.HandoverDate) == nil {
		return nil, err
	}
	return ptr(dates.AddMonths(*h.HandoverDate, int(h.Settings.DefectDeadlineMonths))), nil
}

// insertDefect writes the defect and its "created" event and answers the id. No reminder task: CreateDefect adds that.
func insertDefect(c *app.Ctx, in contract.CreateDefectRequest, createdBy *string) (id string, err error) {
	err = c.Tx(func() error {
		if err := assertDefectRefs(c, in.RoomID.V, in.AssetID.V, in.ResponsibleContactID.V); err != nil {
			return err
		}
		deadline, source := in.DeadlineDate.V, contract.DefectDeadlineSourceManual
		if !in.DeadlineDate.Set {
			if deadline, err = handoverDeadline(c); err != nil {
				return err
			}
			if deadline != nil {
				source = contract.DefectDeadlineSourceHandover
			}
		}
		highest, err := db.Value[int64](c.DB, "SELECT coalesce(max(number), 0) FROM defects")
		if err != nil {
			return err
		}
		inserted, err := db.Insert[row.Defect](c.DB, db.Set{
			"number": highest + 1, "title": in.Title, "description_md": in.DescriptionMd, "severity": in.Severity,
			"room_id": in.RoomID.V, "asset_id": in.AssetID.V, "location_detail": in.LocationDetail.V,
			"discovered_on": or(in.DiscoveredOn, c.Today), "reported_on": in.ReportedOn.V,
			"responsible_contact_id": in.ResponsibleContactID.V, "deadline_date": deadline, "deadline_source": source,
			"created_by": createdBy,
		})
		if err != nil {
			return err
		}
		id = inserted.ID
		_, err = db.Insert[row.DefectEvent](c.DB, db.Set{
			"defect_id": id, "at": c.Instant(), "user_id": createdBy, "type": contract.DefectEventTypeCreated,
			"to_status": contract.DefectStatusOpen, "created_at": c.Instant(),
		})
		return err
	})
	return id, err
}

// The reminder task is stored text, so it is written in the base language of the app.
var defectPriority = map[string]string{"low": "low", "medium": "normal", "high": "high"}

// syncDefectReminder keeps one reminder task per defect in step with it: a one-off task on the deadline (with a "report
// the defect" preparation) while the defect needs attention and has one; archived once it is fixed or rejected or has no
// deadline; brought back when the defect is reopened.
func syncDefectReminder(c *app.Ctx, d contract.Defect) error {
	type reminder struct {
		ID         string
		ArchivedAt *dates.Instant
	}
	existing, err := db.QueryOne[reminder](c.DB,
		"SELECT id, archived_at FROM tasks WHERE external_source = 'defect' AND external_ref = ?", d.ID)
	if err != nil {
		return err
	}
	if d.DeadlineDate == nil || !activeDefect(d.Status) {
		if existing != nil && existing.ArchivedAt == nil {
			_, err = UpdateTask(c, existing.ID, contract.UpdateTaskRequest{Archived: ptr(true)})
		}
		return err
	}

	title := i18n.T("de", "defect_reminder_title", i18n.Args{"number": d.Number, "title": d.Title})
	trigger := contract.Trigger{V: 1, Type: "one_off", Date: d.DeadlineDate}
	url := "/defects/" + d.ID
	if existing != nil {
		_, err = UpdateTask(c, existing.ID, contract.UpdateTaskRequest{
			Title: &title, Priority: ptr(defectPriority[d.Severity]), AssetID: schema.Maybe(d.AssetID),
			RoomID: schema.Maybe(d.RoomID), Trigger: &trigger, ExternalURL: some(url), Archived: ptr(false),
		})
		return err
	}
	task, err := CreateTask(c, contract.CreateTaskRequest{
		Title: title, Category: "defect", Priority: defectPriority[d.Severity], AssetID: schema.Maybe(d.AssetID),
		RoomID: schema.Maybe(d.RoomID), Trigger: trigger, AssignMode: "none", RotationOrder: []string{},
		RotationStrategy: "alternate", NotifyMode: "all", Source: "system", ExternalSource: some("defect"),
		ExternalRef: some(d.ID), ExternalURL: some(url),
	}, nil)
	if err != nil {
		return err
	}
	_, err = createPreparation(c, task.ID, contract.CreatePreparationRequest{
		Title: i18n.T("de", "defect_reminder_prep"), Kind: "generic",
		LeadDays: some(int64(contract.ReminderLeadDays)), Qty: 1,
	})
	return err
}

// reminded brings the reminder task in step with the defect and answers the defect as it then is.
func reminded(c *app.Ctx, id string) (contract.Defect, error) {
	d, err := GetDefect(c, id)
	if err != nil {
		return d, err
	}
	if err := syncDefectReminder(c, d); err != nil {
		return d, err
	}
	return GetDefect(c, id)
}

func createDefect(c *app.Ctx, in contract.CreateDefectRequest, createdBy *string) (contract.Defect, error) {
	id, err := insertDefect(c, in, createdBy)
	if err != nil {
		return contract.Defect{}, err
	}
	return reminded(c, id)
}

func CreateDefect(c *app.Ctx, in contract.CreateDefectRequest) (contract.Defect, error) {
	d, err := createDefect(c, in, c.UserID())
	if err != nil {
		return d, err
	}
	return withDefectHTML(d), nil
}

func updateDefect(c *app.Ctx, id string, patch contract.UpdateDefectRequest) (contract.Defect, error) {
	err := c.Tx(func() error {
		if err := assertExists[row.Defect](c, id, "Defect"); err != nil {
			return err
		}
		if err := assertDefectRefs(c, patch.RoomID.V, patch.AssetID.V, patch.ResponsibleContactID.V); err != nil {
			return err
		}
		set := db.From(patch, "deadlineSource")
		if or(patch.DeadlineSource, "") == contract.DefectDeadlineSourceHandover {
			date, err := handoverDeadline(c)
			if err != nil {
				return err
			}
			if date == nil {
				return app.InvalidField("deadlineSource", "The household has no handover date")
			}
			set["deadline_date"], set["deadline_source"] = date, contract.DefectDeadlineSourceHandover
		} else if patch.DeadlineDate.Set {
			set["deadline_source"] = contract.DefectDeadlineSourceManual
		}
		_, err := db.Update[row.Defect](c.DB, set, "WHERE id = ?", id)
		return err
	})
	if err != nil {
		return contract.Defect{}, err
	}
	return reminded(c, id)
}

func UpdateDefect(c *app.Ctx, id string, patch contract.UpdateDefectRequest) (contract.Defect, error) {
	d, err := updateDefect(c, id, patch)
	if err != nil {
		return d, err
	}
	return withDefectHTML(d), nil
}

func changeDefectStatus(c *app.Ctx, id string, in contract.ChangeDefectStatusRequest, userID *string) (contract.DefectDetail, error) {
	err := c.Tx(func() error {
		current, err := GetDefect(c, id)
		if err != nil {
			return err
		}
		if current.Status == in.Status {
			return app.Conflict("The defect already has this status")
		}
		if !slices.Contains(defectTransitions[current.Status], in.Status) {
			return app.Conflict(fmt.Sprintf("A %s defect cannot become %s; reopen it first", current.Status, in.Status))
		}
		reportedOn := in.ReportedOn
		if reportedOn == nil {
			reportedOn = current.ReportedOn
			if reportedOn == nil && in.Status == contract.DefectStatusReported {
				reportedOn = &c.Today
			}
		}
		var fixedOn *string
		if in.Status == contract.DefectStatusFixed {
			fixedOn = ptr(or(in.FixedOn, c.Today))
		}
		if _, err := db.Update[row.Defect](c.DB, db.Set{"status": in.Status, "reported_on": reportedOn, "fixed_on": fixedOn},
			"WHERE id = ?", id); err != nil {
			return err
		}
		_, err = db.Insert[row.DefectEvent](c.DB, db.Set{
			"defect_id": id, "at": c.Instant(), "user_id": userID, "type": contract.DefectEventTypeStatus,
			"from_status": current.Status, "to_status": in.Status, "body_md": or(in.Note, ""), "created_at": c.Instant(),
		})
		return err
	})
	if err != nil {
		return contract.DefectDetail{}, err
	}
	if _, err := reminded(c, id); err != nil {
		return contract.DefectDetail{}, err
	}
	return getDefectDetail(c, id)
}

func ChangeDefectStatus(c *app.Ctx, id string, in contract.ChangeDefectStatusRequest) (contract.DefectDetail, error) {
	d, err := changeDefectStatus(c, id, in, c.UserID())
	if err != nil {
		return d, err
	}
	d.Defect = withDefectHTML(d.Defect)
	return d, nil
}

func addDefectEvent(c *app.Ctx, id string, in contract.AddDefectEventRequest, userID *string) (contract.DefectEvent, error) {
	var none contract.DefectEvent
	if err := assertExists[row.Defect](c, id, "Defect"); err != nil {
		return none, err
	}
	inserted, err := db.Insert[row.DefectEvent](c.DB, db.Set{
		"defect_id": id, "at": c.Instant(), "user_id": userID, "type": in.Type, "body_md": in.BodyMd,
		"external_ref": in.ExternalRef, "created_at": c.Instant(),
	})
	if err != nil {
		return none, err
	}
	event, err := db.QueryOne[contract.DefectEvent](c.DB, selectDefectEvents+"WHERE e.id = ?", inserted.ID)
	if err != nil || event == nil {
		return none, orNotFound(err, "Defect")
	}
	return *event, nil
}

func AddDefectEvent(c *app.Ctx, id string, in contract.AddDefectEventRequest) (contract.DefectEvent, error) {
	return addDefectEvent(c, id, in, c.UserID())
}

// DeleteDefect removes the defect with its events, comments, attachments and reminder task.
func DeleteDefect(c *app.Ctx, id string) error {
	err := c.Tx(func() error {
		if err := assertExists[row.Defect](c, id, "Defect"); err != nil {
			return err
		}
		reminders, err := db.Query[string](c.DB, "SELECT id FROM tasks WHERE external_source = 'defect' AND external_ref = ?", id)
		if err != nil {
			return err
		}
		for _, task := range reminders {
			if err := DeleteTask(c, task); err != nil {
				return err
			}
		}
		return deleteByID[row.Defect](c, id, "Defect")
	})
	if err != nil {
		return err
	}
	return removeOwnedAttachments(c, "defect", id)
}

// defectTimeline is the events and comments of one defect, oldest first (events before comments at the same instant).
// The text of an event has no HTML yet.
func defectTimeline(c *app.Ctx, viewer Viewer, id string) ([]contract.DefectTimelineItem, error) {
	if err := assertExists[row.Defect](c, id, "Defect"); err != nil {
		return nil, err
	}
	events, err := defectEventsOf(c, id)
	if err != nil {
		return nil, err
	}
	comments, err := allCommentsOf(c, viewer, "defect", id)
	if err != nil {
		return nil, err
	}
	items := make([]contract.DefectTimelineItem, 0, len(events)+len(comments))
	for _, e := range events {
		items = append(items, contract.DefectTimelineItem{
			Kind: "event", ID: e.ID, At: e.At, UserID: e.UserID, UserName: e.UserName, Type: &e.Type,
			FromStatus: schema.Maybe(e.FromStatus), ToStatus: schema.Maybe(e.ToStatus), BodyMd: e.BodyMd,
			ExternalRef: schema.Maybe(e.ExternalRef),
		})
	}
	for _, comment := range comments {
		item := contract.DefectTimelineItem{
			Kind: "comment", ID: comment.ID, At: comment.CreatedAt, BodyMd: comment.BodyMd, BodyHTML: comment.BodyHTML,
			EditedAt: schema.Maybe(comment.EditedAt), Deleted: &comment.Deleted,
		}
		if comment.Author != nil {
			item.UserID, item.UserName = &comment.Author.ID, &comment.Author.DisplayName
		}
		items = append(items, item)
	}
	slices.SortStableFunc(items, func(a, b contract.DefectTimelineItem) int { return cmp.Compare(a.At, b.At) })
	return items, nil
}

func DefectTimeline(c *app.Ctx, id string) (out contract.DefectTimelineResponse, err error) {
	viewer := Viewer{}
	if c.User != nil {
		viewer = Viewer{ID: c.User.ID, Admin: c.User.Role == contract.UserRoleAdmin}
	}
	out.Items, err = defectTimeline(c, viewer, id)
	for i := range out.Items {
		if out.Items[i].Kind == "event" {
			out.Items[i].BodyHTML = noteHTML(&out.Items[i].BodyMd)
		}
	}
	return out, err
}

// ExportDefects is the handover list as a PDF, in the language of the caller.
func ExportDefects(c *app.Ctx, q contract.ExportDefectsQuery) (contract.Binary, error) {
	locale := ""
	if c.User != nil {
		locale = c.User.Locale
	}
	pdf, err := defectPDF(c, q, locale)
	return contract.Binary{Status: http.StatusOK, Body: pdf, Header: http.Header{
		"Content-Type":        {"application/pdf"},
		"Content-Disposition": {`attachment; filename="defects-` + c.Today + `.pdf"`},
	}}, err
}

// recomputeHandoverDeadlines: deadlines derived from the handover date follow the household's handover date and deadline
// months; call after either changed.
func recomputeHandoverDeadlines(c *app.Ctx) error {
	date, err := handoverDeadline(c)
	if err != nil {
		return err
	}
	ids, err := db.Query[string](c.DB, "SELECT id FROM defects WHERE deadline_source = ? AND deadline_date IS NOT ?",
		contract.DefectDeadlineSourceHandover, date)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := db.Update[row.Defect](c.DB, db.Set{"deadline_date": date}, "WHERE id = ?", id); err != nil {
			return err
		}
		if _, err := reminded(c, id); err != nil {
			return err
		}
	}
	return nil
}
