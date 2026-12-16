-- A fixed assignment may name several people who are jointly responsible. The list is JSON on the task and on its cached
-- verdict; the single-assignee columns stay as the first of the list, so nothing that reads them changes.
ALTER TABLE `task_state` ADD `current_assignee_user_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `assignee_user_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
UPDATE `tasks` SET `assignee_user_ids` = json_array(`assignee_user_id`) WHERE `assign_mode` = 'fixed' AND `assignee_user_id` IS NOT NULL;--> statement-breakpoint
UPDATE `task_state` SET `current_assignee_user_ids` = json_array(`current_assignee_user_id`) WHERE `current_assignee_user_id` IS NOT NULL;
