-- Whole indexes on the entry of `cost_entry_shares` and `cost_entry_payers`. 0035 replaced the primary key (entry_id, user_id)
-- of the shares by two partial unique indexes (a share is a member's or an outside person's), and the payers have the same
-- two; SQLite cannot answer `where entry_id = ?` from a partial index, so reading an entry's people and the cascade of
-- deleting an entry scanned the whole table (4,000 entries: 74 ms before, 20 s after). Nothing else changes.
CREATE INDEX `cost_entry_payers_entry_id_idx` ON `cost_entry_payers` (`entry_id`);--> statement-breakpoint
CREATE INDEX `cost_entry_shares_entry_id_idx` ON `cost_entry_shares` (`entry_id`);
