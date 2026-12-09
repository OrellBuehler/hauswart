-- Foreign currency in the balances, several payers on an entry and people outside the household in a cost book.
--
-- Two tables are rebuilt because SQLite cannot make a column nullable or change a primary key in place: `cost_entry_shares`
-- (a share is a member's `user_id` or an outside person's `participant_id`, so the primary key (entry, user) becomes two
-- unique indexes) and `settlements` (each side is a member or an outside person). drizzle-kit writes the copy with every
-- column of the new table, including the ones the old table does not have, and the `"date" desc` index without its
-- quoting; both are fixed by hand here. Every old row keeps its member: the new columns stay null. Nothing else is rebuilt:
-- `cost_entries` only gains nullable columns.
CREATE TABLE `cost_book_participants` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text NOT NULL,
	`user_id` text,
	`name` text,
	`archived_at` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `cost_books`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "cost_book_participants_one_kind" CHECK(("cost_book_participants"."user_id" is null) <> ("cost_book_participants"."name" is null)),
	CONSTRAINT "cost_book_participants_name_length" CHECK("cost_book_participants"."name" is null or length("cost_book_participants"."name") between 1 and 60)
);
--> statement-breakpoint
CREATE INDEX `cost_book_participants_book_idx` ON `cost_book_participants` (`book_id`,`sort_order`);--> statement-breakpoint
CREATE UNIQUE INDEX `cost_book_participants_user_idx` ON `cost_book_participants` (`book_id`,`user_id`) WHERE "cost_book_participants"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `cost_book_participants_name_idx` ON `cost_book_participants` (`book_id`,lower("name")) WHERE "cost_book_participants"."name" is not null;--> statement-breakpoint
CREATE INDEX `cost_book_participants_user_id_idx` ON `cost_book_participants` (`user_id`);--> statement-breakpoint
CREATE TABLE `cost_entry_payers` (
	`entry_id` text NOT NULL,
	`user_id` text,
	`participant_id` text,
	`amount_minor` integer NOT NULL,
	FOREIGN KEY (`entry_id`) REFERENCES `cost_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`participant_id`) REFERENCES `cost_book_participants`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "cost_entry_payers_amount_positive" CHECK("cost_entry_payers"."amount_minor" > 0),
	CONSTRAINT "cost_entry_payers_one_person" CHECK(("cost_entry_payers"."user_id" is null) <> ("cost_entry_payers"."participant_id" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cost_entry_payers_entry_user_idx` ON `cost_entry_payers` (`entry_id`,`user_id`) WHERE "cost_entry_payers"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `cost_entry_payers_entry_participant_idx` ON `cost_entry_payers` (`entry_id`,`participant_id`) WHERE "cost_entry_payers"."participant_id" is not null;--> statement-breakpoint
CREATE INDEX `cost_entry_payers_user_id_idx` ON `cost_entry_payers` (`user_id`);--> statement-breakpoint
CREATE INDEX `cost_entry_payers_participant_id_idx` ON `cost_entry_payers` (`participant_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_settlements` (
	`id` text PRIMARY KEY NOT NULL,
	`book_id` text,
	`from_user_id` text,
	`from_participant_id` text,
	`to_user_id` text,
	`to_participant_id` text,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`exchange_rate` text,
	`base_amount_minor` integer,
	`base_currency` text,
	`date` text NOT NULL,
	`note` text,
	`created_by` text,
	`idempotency_key` text,
	`created_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch('subsec') * 1000) NOT NULL,
	FOREIGN KEY (`book_id`) REFERENCES `cost_books`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`from_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`from_participant_id`) REFERENCES `cost_book_participants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`to_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`to_participant_id`) REFERENCES `cost_book_participants`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "settlements_amount_positive" CHECK("__new_settlements"."amount_minor" > 0),
	CONSTRAINT "settlements_one_from" CHECK(("__new_settlements"."from_user_id" is null) <> ("__new_settlements"."from_participant_id" is null)),
	CONSTRAINT "settlements_one_to" CHECK(("__new_settlements"."to_user_id" is null) <> ("__new_settlements"."to_participant_id" is null)),
	CONSTRAINT "settlements_two_people" CHECK(coalesce("__new_settlements"."from_user_id", "__new_settlements"."from_participant_id") <> coalesce("__new_settlements"."to_user_id", "__new_settlements"."to_participant_id")),
	CONSTRAINT "settlements_outside_in_a_book" CHECK(("__new_settlements"."from_participant_id" is null and "__new_settlements"."to_participant_id" is null) or "__new_settlements"."book_id" is not null)
);
--> statement-breakpoint
INSERT INTO `__new_settlements`("id", "book_id", "from_user_id", "to_user_id", "amount_minor", "currency", "date", "note", "created_by", "idempotency_key", "created_at", "updated_at") SELECT "id", "book_id", "from_user_id", "to_user_id", "amount_minor", "currency", "date", "note", "created_by", "idempotency_key", "created_at", "updated_at" FROM `settlements`;--> statement-breakpoint
DROP TABLE `settlements`;--> statement-breakpoint
ALTER TABLE `__new_settlements` RENAME TO `settlements`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `settlements_idempotency_idx` ON `settlements` (`created_by`,`idempotency_key`) WHERE "settlements"."idempotency_key" is not null;--> statement-breakpoint
CREATE INDEX `settlements_date_idx` ON `settlements` ("date" desc);--> statement-breakpoint
CREATE INDEX `settlements_book_id_idx` ON `settlements` (`book_id`);--> statement-breakpoint
CREATE INDEX `settlements_from_user_idx` ON `settlements` (`from_user_id`);--> statement-breakpoint
CREATE INDEX `settlements_to_user_idx` ON `settlements` (`to_user_id`);--> statement-breakpoint
CREATE INDEX `settlements_from_participant_idx` ON `settlements` (`from_participant_id`);--> statement-breakpoint
CREATE INDEX `settlements_to_participant_idx` ON `settlements` (`to_participant_id`);--> statement-breakpoint
CREATE TABLE `__new_cost_entry_shares` (
	`entry_id` text NOT NULL,
	`user_id` text,
	`participant_id` text,
	`share_bps` integer NOT NULL,
	`share_minor` integer,
	FOREIGN KEY (`entry_id`) REFERENCES `cost_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`participant_id`) REFERENCES `cost_book_participants`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "cost_entry_shares_one_person" CHECK(("__new_cost_entry_shares"."user_id" is null) <> ("__new_cost_entry_shares"."participant_id" is null))
);
--> statement-breakpoint
INSERT INTO `__new_cost_entry_shares`("entry_id", "user_id", "share_bps", "share_minor") SELECT "entry_id", "user_id", "share_bps", "share_minor" FROM `cost_entry_shares`;--> statement-breakpoint
DROP TABLE `cost_entry_shares`;--> statement-breakpoint
ALTER TABLE `__new_cost_entry_shares` RENAME TO `cost_entry_shares`;--> statement-breakpoint
CREATE UNIQUE INDEX `cost_entry_shares_entry_user_idx` ON `cost_entry_shares` (`entry_id`,`user_id`) WHERE "cost_entry_shares"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `cost_entry_shares_entry_participant_idx` ON `cost_entry_shares` (`entry_id`,`participant_id`) WHERE "cost_entry_shares"."participant_id" is not null;--> statement-breakpoint
CREATE INDEX `cost_entry_shares_user_id_idx` ON `cost_entry_shares` (`user_id`);--> statement-breakpoint
CREATE INDEX `cost_entry_shares_participant_id_idx` ON `cost_entry_shares` (`participant_id`);--> statement-breakpoint
ALTER TABLE `cost_entries` ADD `exchange_rate` text;--> statement-breakpoint
ALTER TABLE `cost_entries` ADD `base_amount_minor` integer;--> statement-breakpoint
ALTER TABLE `cost_entries` ADD `base_currency` text;