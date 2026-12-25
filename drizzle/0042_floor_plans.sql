CREATE TABLE `floor_plan_assets` (
	`asset_id` text PRIMARY KEY NOT NULL,
	`plan_room_id` text NOT NULL,
	`x` integer NOT NULL,
	`y` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`plan_room_id`) REFERENCES `floor_plan_rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `floor_plan_assets_plan_room_id_idx` ON `floor_plan_assets` (`plan_room_id`);--> statement-breakpoint
CREATE TABLE `floor_plan_rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`plan_id` text NOT NULL,
	`room_id` text,
	`x` integer NOT NULL,
	`y` integer NOT NULL,
	`rotation` integer DEFAULT 0 NOT NULL,
	`geometry` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`plan_id`) REFERENCES `floor_plans`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`room_id`) REFERENCES `rooms`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `floor_plan_rooms_plan_id_idx` ON `floor_plan_rooms` (`plan_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `floor_plan_rooms_room_id_idx` ON `floor_plan_rooms` (`room_id`);--> statement-breakpoint
CREATE TABLE `floor_plans` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL
);
