CREATE TABLE `cost_forecast_choices` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`ref` text NOT NULL,
	`choice` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cost_forecast_choices_ref_idx` ON `cost_forecast_choices` (`source`,`ref`);--> statement-breakpoint
ALTER TABLE `assets` ADD `expected_life_years` integer;--> statement-breakpoint
ALTER TABLE `assets` ADD `replacement_cost_minor` integer;--> statement-breakpoint
ALTER TABLE `assets` ADD `replacement_cost_currency` text;--> statement-breakpoint
ALTER TABLE `tasks` ADD `expected_cost_minor` integer;--> statement-breakpoint
ALTER TABLE `tasks` ADD `expected_cost_currency` text;