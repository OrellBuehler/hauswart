-- Cost entries and recurring costs join the full-text index (see 0006_search_index: no secret text enters the index, free text is
-- cut off at the first ':::' whenever it mentions 'secret'): the title, and as text the payee and the notes. Budgets have no text of
-- their own (they are named after a category and a book) and are searched without the index.
-- `search_vocab` lists the words of the index, so that a search also finds a word inside a longer one and one with a typo. It
-- holds nothing itself: fts5vocab reads the words from `search_fts`.
CREATE VIRTUAL TABLE `search_vocab` USING fts5vocab('search_fts', 'row');
--> statement-breakpoint
CREATE TRIGGER `search_cost_entries_ai` AFTER INSERT ON `cost_entries` BEGIN
	INSERT INTO search_fts (kind, ref, title, body) VALUES ('cost', NEW.id, NEW.title, trim(coalesce(NEW.payee, '') || ' ' || CASE WHEN instr(lower(coalesce(NEW.notes, '')), 'secret') > 0 AND instr(coalesce(NEW.notes, ''), ':::') > 0 THEN substr(coalesce(NEW.notes, ''), 1, instr(coalesce(NEW.notes, ''), ':::') - 1) ELSE coalesce(NEW.notes, '') END));
END;
--> statement-breakpoint
CREATE TRIGGER `search_cost_entries_au` AFTER UPDATE OF `title`, `payee`, `notes` ON `cost_entries` BEGIN
	DELETE FROM search_fts WHERE kind = 'cost' AND ref = OLD.id;
	INSERT INTO search_fts (kind, ref, title, body) VALUES ('cost', NEW.id, NEW.title, trim(coalesce(NEW.payee, '') || ' ' || CASE WHEN instr(lower(coalesce(NEW.notes, '')), 'secret') > 0 AND instr(coalesce(NEW.notes, ''), ':::') > 0 THEN substr(coalesce(NEW.notes, ''), 1, instr(coalesce(NEW.notes, ''), ':::') - 1) ELSE coalesce(NEW.notes, '') END));
END;
--> statement-breakpoint
CREATE TRIGGER `search_cost_entries_ad` AFTER DELETE ON `cost_entries` BEGIN
	DELETE FROM search_fts WHERE kind = 'cost' AND ref = OLD.id;
END;
--> statement-breakpoint
INSERT INTO search_fts (kind, ref, title, body) SELECT 'cost', id, title, trim(coalesce(payee, '') || ' ' || CASE WHEN instr(lower(coalesce(notes, '')), 'secret') > 0 AND instr(coalesce(notes, ''), ':::') > 0 THEN substr(coalesce(notes, ''), 1, instr(coalesce(notes, ''), ':::') - 1) ELSE coalesce(notes, '') END) FROM `cost_entries`;
--> statement-breakpoint
CREATE TRIGGER `search_cost_recurrences_ai` AFTER INSERT ON `cost_recurrences` BEGIN
	INSERT INTO search_fts (kind, ref, title, body) VALUES ('recurring_cost', NEW.id, NEW.title, trim(coalesce(NEW.payee, '') || ' ' || CASE WHEN instr(lower(coalesce(NEW.notes, '')), 'secret') > 0 AND instr(coalesce(NEW.notes, ''), ':::') > 0 THEN substr(coalesce(NEW.notes, ''), 1, instr(coalesce(NEW.notes, ''), ':::') - 1) ELSE coalesce(NEW.notes, '') END));
END;
--> statement-breakpoint
CREATE TRIGGER `search_cost_recurrences_au` AFTER UPDATE OF `title`, `payee`, `notes` ON `cost_recurrences` BEGIN
	DELETE FROM search_fts WHERE kind = 'recurring_cost' AND ref = OLD.id;
	INSERT INTO search_fts (kind, ref, title, body) VALUES ('recurring_cost', NEW.id, NEW.title, trim(coalesce(NEW.payee, '') || ' ' || CASE WHEN instr(lower(coalesce(NEW.notes, '')), 'secret') > 0 AND instr(coalesce(NEW.notes, ''), ':::') > 0 THEN substr(coalesce(NEW.notes, ''), 1, instr(coalesce(NEW.notes, ''), ':::') - 1) ELSE coalesce(NEW.notes, '') END));
END;
--> statement-breakpoint
CREATE TRIGGER `search_cost_recurrences_ad` AFTER DELETE ON `cost_recurrences` BEGIN
	DELETE FROM search_fts WHERE kind = 'recurring_cost' AND ref = OLD.id;
END;
--> statement-breakpoint
INSERT INTO search_fts (kind, ref, title, body) SELECT 'recurring_cost', id, title, trim(coalesce(payee, '') || ' ' || CASE WHEN instr(lower(coalesce(notes, '')), 'secret') > 0 AND instr(coalesce(notes, ''), ':::') > 0 THEN substr(coalesce(notes, ''), 1, instr(coalesce(notes, ''), ':::') - 1) ELSE coalesce(notes, '') END) FROM `cost_recurrences`;
