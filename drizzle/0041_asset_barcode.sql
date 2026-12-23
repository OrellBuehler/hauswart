ALTER TABLE `assets` ADD `barcode` text;
--> statement-breakpoint
-- A device is found by its barcode and by its serial number, however they are written: both join the body of the asset's
-- row in the search index, once as entered and, when that differs, once without spaces, hyphens, dots, slashes and colons ("SN 12-34"
-- is found by "SN1234" too). Every trigger that writes an asset's row (0006, 0016) is replaced by one with the same body, and the rows
-- that are there are written again.
DROP TRIGGER `search_assets_ai`;
--> statement-breakpoint
DROP TRIGGER `search_assets_au`;
--> statement-breakpoint
DROP TRIGGER `search_vehicle_details_ai`;
--> statement-breakpoint
DROP TRIGGER `search_vehicle_details_au`;
--> statement-breakpoint
DROP TRIGGER `search_vehicle_details_ad`;
--> statement-breakpoint
CREATE TRIGGER `search_assets_ai` AFTER INSERT ON `assets` WHEN NEW.archived_at IS NULL BEGIN
	INSERT INTO search_fts (kind, ref, title, body) VALUES ('asset', NEW.id, NEW.name, coalesce(NEW.manufacturer, '') || ' ' || coalesce(NEW.model, '') || ' ' || coalesce(NEW.serial_number, '') || ' ' || coalesce(NEW.barcode, '') || ' ' || coalesce(NEW.category, '') || ' ' || coalesce(NEW.species, '') || ' ' || CASE WHEN instr(lower(coalesce(NEW.notes, '')), 'secret') > 0 AND instr(coalesce(NEW.notes, ''), ':::') > 0 THEN substr(coalesce(NEW.notes, ''), 1, instr(coalesce(NEW.notes, ''), ':::') - 1) ELSE coalesce(NEW.notes, '') END || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(NEW.serial_number, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(NEW.serial_number, '')), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(NEW.barcode, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(NEW.barcode, '')), ''));
END;
--> statement-breakpoint
CREATE TRIGGER `search_assets_au` AFTER UPDATE OF `name`, `manufacturer`, `model`, `serial_number`, `barcode`, `category`, `species`, `notes`, `archived_at` ON `assets` BEGIN
	DELETE FROM search_fts WHERE kind = 'asset' AND ref = OLD.id;
	INSERT INTO search_fts (kind, ref, title, body) SELECT 'asset', NEW.id, NEW.name, coalesce(NEW.manufacturer, '') || ' ' || coalesce(NEW.model, '') || ' ' || coalesce(NEW.serial_number, '') || ' ' || coalesce(NEW.barcode, '') || ' ' || coalesce(NEW.category, '') || ' ' || coalesce(NEW.species, '') || ' ' || CASE WHEN instr(lower(coalesce(NEW.notes, '')), 'secret') > 0 AND instr(coalesce(NEW.notes, ''), ':::') > 0 THEN substr(coalesce(NEW.notes, ''), 1, instr(coalesce(NEW.notes, ''), ':::') - 1) ELSE coalesce(NEW.notes, '') END || ' ' || coalesce((SELECT plate || ' ' || replace(replace(replace(plate, ' ', ''), '-', ''), '.', '') FROM vehicle_details WHERE asset_id = NEW.id AND plate IS NOT NULL), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(NEW.serial_number, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(NEW.serial_number, '')), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(NEW.barcode, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(NEW.barcode, '')), '') WHERE NEW.archived_at IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER `search_vehicle_details_ai` AFTER INSERT ON `vehicle_details` BEGIN
	DELETE FROM search_fts WHERE kind = 'asset' AND ref = NEW.asset_id;
	INSERT INTO search_fts (kind, ref, title, body) SELECT 'asset', a.id, a.name, coalesce(a.manufacturer, '') || ' ' || coalesce(a.model, '') || ' ' || coalesce(a.serial_number, '') || ' ' || coalesce(a.barcode, '') || ' ' || coalesce(a.category, '') || ' ' || coalesce(a.species, '') || ' ' || CASE WHEN instr(lower(coalesce(a.notes, '')), 'secret') > 0 AND instr(coalesce(a.notes, ''), ':::') > 0 THEN substr(coalesce(a.notes, ''), 1, instr(coalesce(a.notes, ''), ':::') - 1) ELSE coalesce(a.notes, '') END || ' ' || coalesce((SELECT plate || ' ' || replace(replace(replace(plate, ' ', ''), '-', ''), '.', '') FROM vehicle_details WHERE asset_id = a.id AND plate IS NOT NULL), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(a.serial_number, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(a.serial_number, '')), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(a.barcode, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(a.barcode, '')), '') FROM assets a WHERE a.id = NEW.asset_id AND a.archived_at IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER `search_vehicle_details_au` AFTER UPDATE OF `plate` ON `vehicle_details` BEGIN
	DELETE FROM search_fts WHERE kind = 'asset' AND ref = NEW.asset_id;
	INSERT INTO search_fts (kind, ref, title, body) SELECT 'asset', a.id, a.name, coalesce(a.manufacturer, '') || ' ' || coalesce(a.model, '') || ' ' || coalesce(a.serial_number, '') || ' ' || coalesce(a.barcode, '') || ' ' || coalesce(a.category, '') || ' ' || coalesce(a.species, '') || ' ' || CASE WHEN instr(lower(coalesce(a.notes, '')), 'secret') > 0 AND instr(coalesce(a.notes, ''), ':::') > 0 THEN substr(coalesce(a.notes, ''), 1, instr(coalesce(a.notes, ''), ':::') - 1) ELSE coalesce(a.notes, '') END || ' ' || coalesce((SELECT plate || ' ' || replace(replace(replace(plate, ' ', ''), '-', ''), '.', '') FROM vehicle_details WHERE asset_id = a.id AND plate IS NOT NULL), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(a.serial_number, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(a.serial_number, '')), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(a.barcode, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(a.barcode, '')), '') FROM assets a WHERE a.id = NEW.asset_id AND a.archived_at IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER `search_vehicle_details_ad` AFTER DELETE ON `vehicle_details` BEGIN
	DELETE FROM search_fts WHERE kind = 'asset' AND ref = OLD.asset_id;
	INSERT INTO search_fts (kind, ref, title, body) SELECT 'asset', a.id, a.name, coalesce(a.manufacturer, '') || ' ' || coalesce(a.model, '') || ' ' || coalesce(a.serial_number, '') || ' ' || coalesce(a.barcode, '') || ' ' || coalesce(a.category, '') || ' ' || coalesce(a.species, '') || ' ' || CASE WHEN instr(lower(coalesce(a.notes, '')), 'secret') > 0 AND instr(coalesce(a.notes, ''), ':::') > 0 THEN substr(coalesce(a.notes, ''), 1, instr(coalesce(a.notes, ''), ':::') - 1) ELSE coalesce(a.notes, '') END || ' ' || coalesce((SELECT plate || ' ' || replace(replace(replace(plate, ' ', ''), '-', ''), '.', '') FROM vehicle_details WHERE asset_id = a.id AND plate IS NOT NULL), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(a.serial_number, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(a.serial_number, '')), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(a.barcode, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(a.barcode, '')), '') FROM assets a WHERE a.id = OLD.asset_id AND a.archived_at IS NULL;
END;
--> statement-breakpoint
DELETE FROM search_fts WHERE kind = 'asset';
--> statement-breakpoint
INSERT INTO search_fts (kind, ref, title, body) SELECT 'asset', a.id, a.name, coalesce(a.manufacturer, '') || ' ' || coalesce(a.model, '') || ' ' || coalesce(a.serial_number, '') || ' ' || coalesce(a.barcode, '') || ' ' || coalesce(a.category, '') || ' ' || coalesce(a.species, '') || ' ' || CASE WHEN instr(lower(coalesce(a.notes, '')), 'secret') > 0 AND instr(coalesce(a.notes, ''), ':::') > 0 THEN substr(coalesce(a.notes, ''), 1, instr(coalesce(a.notes, ''), ':::') - 1) ELSE coalesce(a.notes, '') END || ' ' || coalesce((SELECT plate || ' ' || replace(replace(replace(plate, ' ', ''), '-', ''), '.', '') FROM vehicle_details WHERE asset_id = a.id AND plate IS NOT NULL), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(a.serial_number, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(a.serial_number, '')), '') || ' ' || coalesce(nullif(replace(replace(replace(replace(replace(coalesce(a.barcode, ''), ' ', ''), '-', ''), '.', ''), '/', ''), ':', ''), coalesce(a.barcode, '')), '') FROM assets a WHERE a.archived_at IS NULL;
