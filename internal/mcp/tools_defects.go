package mcp

import (
	"fmt"

	"github.com/orellbuehler/hauswart/internal/contract"
	"github.com/orellbuehler/hauswart/internal/schema"
)

func defectID() kind { return str().desc("Defect id, from list_defects") }

func markdown() kind { return text().desc("Markdown") }

func defectRow(d contract.Defect) row {
	return row{
		{"id", d.ID},
		{"number", d.Number},
		{"title", d.Title},
		{"status", d.Status},
		{"severity", d.Severity},
		{"room", d.RoomName},
		{"asset", d.AssetName},
		{"location", d.LocationDetail},
		{"discoveredOn", d.DiscoveredOn},
		{"reportedOn", d.ReportedOn},
		{"fixedOn", d.FixedOn},
		{"deadline", d.DeadlineDate},
		{"responsible", d.ResponsibleContactName},
		{"comments", count(d.CommentCount)},
	}
}

func timelineRow(item contract.DefectTimelineItem) row {
	start := row{{"at", item.At.ISO()}, {"by", item.UserName}}
	if item.Kind == "event" {
		return start.with(
			entry{"type", item.Type},
			entry{"from", item.FromStatus.V},
			entry{"to", item.ToStatus.V},
			entry{"text", item.BodyMd},
			entry{"reference", item.ExternalRef.V},
		)
	}
	deleted := item.Deleted != nil && *item.Deleted
	var body any
	if !deleted {
		body = item.BodyMd
	}
	return start.with(entry{"type", "comment"}, entry{"text", body}, entry{"edited", flag(item.EditedAt.V != nil)}, entry{"deleted", flag(deleted)})
}

func deadline(d contract.Defect) string {
	if d.DeadlineDate == nil || *d.DeadlineDate == "" {
		return ""
	}
	return ", deadline " + *d.DeadlineDate
}

var listDefects = &tool{
	name:        "list_defects",
	title:       "List defects",
	description: "Defects (Mängel) of the apartment with a running number, status, severity and deadline. status: `active` (default; open, reported and in progress, by deadline), `all`, or one of open|reported|in_progress|fixed|rejected. Optional filters: severity, room and asset (id or name), q (text in title and description). Use before reporting a new defect to avoid duplicates; read one with get_defect.",
	mode:        reading,
	input: fields{
		{"status", enum(append([]string{"active", "all"}, contract.DefectStatuses...)...).def("active")},
		{"severity", enum(contract.DefectSeverities...).opt()},
		{"room", text()},
		{"asset", text()},
		{"q", str().trim().opt()},
		{"limit", integer().def(30)},
		{"cursor", text()},
	},
	run: handle(func(s *session, in struct {
		Status   string  `json:"status"`
		Severity *string `json:"severity"`
		Room     string  `json:"room"`
		Asset    string  `json:"asset"`
		Q        *string `json:"q"`
		Limit    int64   `json:"limit"`
		Cursor   *string `json:"cursor"`
	}) (result, error) {
		q := query{"severity": in.Severity, "q": in.Q, "cursor": in.Cursor, "limit": in.Limit}
		switch in.Status {
		case "active":
			q["active"] = "true"
		case "all":
		default:
			q["status"] = in.Status
		}
		if in.Room != "" {
			id, err := s.roomID(in.Room)
			if err != nil {
				return result{}, err
			}
			q["roomId"] = id
		}
		if in.Asset != "" {
			id, err := s.assetID(in.Asset)
			if err != nil {
				return result{}, err
			}
			q["assetId"] = id
		}
		page, err := get(s, contract.OpDefectsList, q)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "defect") + "." + moreHint(page.NextCursor),
			data:    row{{"defects", rows(page.Items, defectRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var getDefect = &tool{
	name:        "get_defect",
	title:       "Get a defect",
	description: "One defect in full (description, location, dates, deadline, responsible contact, resolution) with its timeline: status changes, notes on correspondence and comments, oldest first, and the names of attached photos and documents.",
	mode:        reading,
	input:       fields{{"id", defectID()}},
	run: handle(func(s *session, in struct {
		ID string `json:"id"`
	}) (result, error) {
		defect, err := get(s, contract.OpDefectsGet, nil, in.ID)
		if err != nil {
			return result{}, err
		}
		timeline, err := get(s, contract.OpDefectsTimeline, nil, in.ID)
		if err != nil {
			return result{}, err
		}
		attachments, err := s.attachmentRows("defect", in.ID)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: fmt.Sprintf("#%d %s: %s%s.", defect.Number, defect.Title, defect.Status, deadline(defect.Defect)),
			data: defectRow(defect.Defect).with(
				entry{"description", defect.DescriptionMd},
				entry{"resolution", defect.ResolutionMd},
				entry{"timeline", rows(timeline.Items, timelineRow)},
				entry{"attachments", attachments},
			),
		}, nil
	}),
}

var createDefect = &tool{
	name:        "create_defect",
	title:       "Report a defect",
	description: "Records a defect. Only title is required; severity defaults to medium, discoveredOn to today. Without deadlineDate the deadline is the handover date plus the household's defect period (when a handover date is set); deadlineDate: null means none. A deadline creates a reminder task. room, asset and responsibleContact can be given by name. Check list_defects first for duplicates.",
	mode:        creating,
	input: fields{
		{"title", str().trim()},
		{"descriptionMd", markdown()},
		{"severity", enum(contract.DefectSeverities...).opt()},
		{"room", text()},
		{"asset", text()},
		{"locationDetail", str().opt().desc("Where exactly, e.g. 'left of the window'")},
		{"discoveredOn", date().opt()},
		{"reportedOn", date().opt().desc("When it was reported to the owner")},
		{"responsibleContact", str().opt().desc("Contact id or name, from list_contacts")},
		{"deadlineDate", date().orNull().opt()},
	},
	run: handle(func(s *session, in struct {
		Title              *string            `json:"title,omitzero"`
		DescriptionMd      *string            `json:"descriptionMd,omitzero"`
		Severity           *string            `json:"severity,omitzero"`
		Room               string             `json:"room,omitzero"`
		Asset              string             `json:"asset,omitzero"`
		LocationDetail     *string            `json:"locationDetail,omitzero"`
		DiscoveredOn       *string            `json:"discoveredOn,omitzero"`
		ReportedOn         *string            `json:"reportedOn,omitzero"`
		ResponsibleContact string             `json:"responsibleContact,omitzero"`
		DeadlineDate       schema.Opt[string] `json:"deadlineDate,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "room", "asset", "responsibleContact")
		if err != nil {
			return result{}, err
		}
		for _, ref := range []struct {
			name, ref string
			id        func(string) (string, error)
		}{{"roomId", in.Room, s.roomID}, {"assetId", in.Asset, s.assetID}, {"responsibleContactId", in.ResponsibleContact, s.contactID}} {
			if ref.ref != "" {
				id, err := ref.id(ref.ref)
				if err != nil {
					return result{}, err
				}
				b[ref.name] = id
			}
		}
		defect, err := send(s, contract.OpDefectsCreate, b)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: fmt.Sprintf("Reported defect #%d \"%s\"%s.", defect.Number, defect.Title, deadline(defect)),
			data:    defectRow(defect),
		}, nil
	}),
}

var setDefectStatus = &tool{
	name:        "set_defect_status",
	title:       "Change the status of a defect",
	description: "Moves a defect to open, reported, in_progress, fixed or rejected and writes the change to its timeline (note explains it). Open, reported and in progress can go to any other status; fixed and rejected can only be reopened. reported sets reportedOn and fixed sets fixedOn to today unless given.",
	mode:        updating,
	input: fields{
		{"id", defectID()},
		{"status", enum(contract.DefectStatuses...)},
		{"note", str().trim().opt().desc("Markdown")},
		{"reportedOn", date().opt()},
		{"fixedOn", date().opt()},
	},
	run: handle(func(s *session, in struct {
		ID         string  `json:"id,omitzero"`
		Status     *string `json:"status,omitzero"`
		Note       *string `json:"note,omitzero"`
		ReportedOn *string `json:"reportedOn,omitzero"`
		FixedOn    *string `json:"fixedOn,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "id")
		if err != nil {
			return result{}, err
		}
		defect, err := send(s, contract.OpDefectsStatus, b, in.ID)
		if err != nil {
			return result{}, err
		}
		return result{
			summary: fmt.Sprintf("Defect #%d \"%s\" is now %s.", defect.Number, defect.Title, defect.Status),
			data:    defectRow(defect.Defect),
		}, nil
	}),
}

var updateDefect = &tool{
	name:        "update_defect",
	title:       "Change a defect",
	description: "Changes a defect's fields (as in create_defect, plus fixedOn and resolutionMd); only the fields passed change, null clears room, asset, locationDetail, reportedOn, responsibleContact, deadlineDate or fixedOn. The status changes with set_defect_status.",
	mode:        updating,
	input: fields{
		{"id", defectID()},
		{"title", text()},
		{"descriptionMd", markdown()},
		{"severity", enum(contract.DefectSeverities...).opt()},
		{"room", clearable()},
		{"asset", clearable()},
		{"locationDetail", clearable()},
		{"discoveredOn", date().opt()},
		{"reportedOn", date().orNull().opt()},
		{"responsibleContact", clearable()},
		{"deadlineDate", date().orNull().opt()},
		{"fixedOn", date().orNull().opt()},
		{"resolutionMd", markdown()},
	},
	run: handle(func(s *session, in struct {
		ID                 string             `json:"id,omitzero"`
		Title              *string            `json:"title,omitzero"`
		DescriptionMd      *string            `json:"descriptionMd,omitzero"`
		Severity           *string            `json:"severity,omitzero"`
		Room               schema.Opt[string] `json:"room,omitzero"`
		Asset              schema.Opt[string] `json:"asset,omitzero"`
		LocationDetail     schema.Opt[string] `json:"locationDetail,omitzero"`
		DiscoveredOn       *string            `json:"discoveredOn,omitzero"`
		ReportedOn         schema.Opt[string] `json:"reportedOn,omitzero"`
		ResponsibleContact schema.Opt[string] `json:"responsibleContact,omitzero"`
		DeadlineDate       schema.Opt[string] `json:"deadlineDate,omitzero"`
		FixedOn            schema.Opt[string] `json:"fixedOn,omitzero"`
		ResolutionMd       *string            `json:"resolutionMd,omitzero"`
	}) (result, error) {
		b, err := bodyOf(in, "id", "room", "asset", "responsibleContact")
		if err != nil {
			return result{}, err
		}
		for _, ref := range []struct {
			name string
			ref  schema.Opt[string]
			id   func(string) (string, error)
		}{{"roomId", in.Room, s.roomID}, {"assetId", in.Asset, s.assetID}, {"responsibleContactId", in.ResponsibleContact, s.contactID}} {
			id, err := idOf(ref.ref, ref.id)
			if err != nil {
				return result{}, err
			}
			b.set(ref.name, id)
		}
		if b, err = changes(b); err != nil {
			return result{}, err
		}
		defect, err := send(s, contract.OpDefectsUpdate, b, in.ID)
		if err != nil {
			return result{}, err
		}
		return result{summary: fmt.Sprintf("Saved defect #%d \"%s\".", defect.Number, defect.Title), data: defectRow(defect)}, nil
	}),
}
