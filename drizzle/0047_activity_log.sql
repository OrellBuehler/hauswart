CREATE TABLE `activity_log` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`seq` integer NOT NULL,
	`actor_user_id` text,
	`source` text NOT NULL,
	`token_name` text,
	`action` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`title` text,
	`parent_type` text,
	`parent_id` text,
	`parent_title` text,
	`changes_json` text DEFAULT '[]' NOT NULL,
	`private_to_user_id` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`actor_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`private_to_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `activity_log_created_at_idx` ON `activity_log` ("created_at" desc);--> statement-breakpoint
CREATE UNIQUE INDEX `activity_log_batch_idx` ON `activity_log` (`batch_id`,`seq`);--> statement-breakpoint
CREATE INDEX `activity_log_entity_idx` ON `activity_log` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `activity_log_parent_idx` ON `activity_log` (`parent_type`,`parent_id`);