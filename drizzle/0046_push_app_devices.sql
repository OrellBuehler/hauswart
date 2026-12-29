CREATE TABLE `push_app_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token_id` text NOT NULL,
	`device_token` text,
	`environment` text NOT NULL,
	`reminds_itself` integer NOT NULL,
	`last_sent_at` integer,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`token_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_app_devices_token_id_unique` ON `push_app_devices` (`token_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `push_app_devices_device_token_unique` ON `push_app_devices` (`device_token`);--> statement-breakpoint
CREATE INDEX `push_app_devices_user_id_idx` ON `push_app_devices` (`user_id`);