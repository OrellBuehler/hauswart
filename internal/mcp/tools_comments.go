package mcp

import (
	"strings"

	"github.com/orellbuehler/hauswart/internal/contract"
)

func commentTarget() (entityType, entityID field) {
	return field{"entityType", enum(contract.CommentEntityTypes...).desc("What the comment is on: task, defect, asset, room, part, contact, service_log, asset_hint, doc_page, cost, insurance_policy or appointment")},
		field{"entityId", str().desc("Its id (for a doc_page the `id` from get_page, not the slug)")}
}

func commentRow(c contract.Comment) row {
	var by, body any
	if c.Author != nil {
		by = c.Author.DisplayName
	}
	if !c.Deleted {
		body = c.BodyMd
	}
	return row{
		{"id", c.ID},
		{"by", by},
		{"at", c.CreatedAt.ISO()},
		{"text", body},
		{"edited", flag(c.EditedAt != nil)},
		{"deleted", flag(c.Deleted)},
	}
}

var listComments = &tool{
	name:        "list_comments",
	title:       "List comments",
	description: "The comment thread of one task, defect, asset, room, part, contact, service log entry, care hint, documentation page, cost entry or insurance policy, oldest first. `text` is the comment's Markdown source. The `commentCount` on those records tells which have one.",
	mode:        reading,
	input: func() fields {
		entityType, entityID := commentTarget()
		return fields{entityType, entityID, {"limit", integer().def(50)}, {"cursor", text()}}
	}(),
	run: handle(func(s *session, in struct {
		EntityType string  `json:"entityType"`
		EntityID   string  `json:"entityId"`
		Limit      int64   `json:"limit"`
		Cursor     *string `json:"cursor"`
	}) (result, error) {
		page, err := get(s, contract.OpCommentsList, query{"entityType": in.EntityType, "entityId": in.EntityID, "limit": in.Limit, "cursor": in.Cursor})
		if err != nil {
			return result{}, err
		}
		return result{
			summary: plural(len(page.Items), "comment") + "." + moreHint(page.NextCursor),
			data:    row{{"comments", rows(page.Items, commentRow)}, {"nextCursor", page.NextCursor}},
		}, nil
	}),
}

var addComment = &tool{
	name:        "add_comment",
	title:       "Add a comment",
	description: "Writes a comment on a task, defect, asset, room, part, contact, service log entry, care hint, documentation page, cost entry, insurance policy or appointment, as the token's user. `bodyMd` is Markdown (at most 10 000 characters) and the app shows it rendered: **bold**, lists and links work, a single line break stays one, raw HTML is shown as text. The other involved household members get a notification, so comment only when it is worth their attention.",
	mode:        creating,
	input: func() fields {
		entityType, entityID := commentTarget()
		return fields{entityType, entityID, {"bodyMd", str().trim()}}
	}(),
	run: handle(func(s *session, in struct {
		EntityType string `json:"entityType"`
		EntityID   string `json:"entityId"`
		BodyMd     string `json:"bodyMd"`
	}) (result, error) {
		comment, err := send(s, contract.OpCommentsCreate, body{"entityType": in.EntityType, "entityId": in.EntityID, "bodyMd": in.BodyMd})
		if err != nil {
			return result{}, err
		}
		return result{summary: "Commented on the " + strings.Replace(in.EntityType, "_", " ", 1) + ".", data: commentRow(comment)}, nil
	}),
}
