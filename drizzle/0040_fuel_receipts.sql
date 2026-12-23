ALTER TABLE `ai_tasks` ADD `odometer` real;--> statement-breakpoint
ALTER TABLE `ai_tasks` ADD `odometer_unit` text;--> statement-breakpoint
ALTER TABLE `ai_tasks` ADD `full_tank` integer;--> statement-breakpoint
ALTER TABLE `ai_tasks` ADD `fuel_date` text;--> statement-breakpoint
-- The `receipt` and `budget` notifications are on by default like the other kinds, so a saved choice gets them added once.
-- An emptied list stays empty.
UPDATE `notification_prefs` SET `push_stages` = json_insert(`push_stages`, '$[#]', 'receipt', '$[#]', 'budget'), `updated_at` = cast(unixepoch('subsec') * 1000 as integer) WHERE json_array_length(`push_stages`) > 0;
