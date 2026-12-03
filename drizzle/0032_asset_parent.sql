-- An asset can be linked to the vehicle it belongs to (a roof box, a child seat). drizzle-kit writes a column added with a foreign key without its
-- action, so ON DELETE is spelled out here as in 0027 to 0030: deleting the vehicle leaves its accessories standing, unlinked.
ALTER TABLE `assets` ADD `parent_asset_id` text REFERENCES assets(id) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
CREATE INDEX `assets_parent_asset_id_idx` ON `assets` (`parent_asset_id`);
