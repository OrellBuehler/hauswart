-- The 3D model of a vehicle: one row per vehicle (the asset is the key, deleting it deletes the row), the stored file by sha256, the
-- names of its nodes and the map from parts to node names.
CREATE TABLE `vehicle_models` (
	`asset_id` text PRIMARY KEY NOT NULL,
	`sha256` text NOT NULL,
	`path` text NOT NULL,
	`size` integer NOT NULL,
	`filename` text NOT NULL,
	`nodes` text DEFAULT '[]' NOT NULL,
	`part_map` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`asset_id`) REFERENCES `assets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `vehicle_models_sha256_idx` ON `vehicle_models` (`sha256`);