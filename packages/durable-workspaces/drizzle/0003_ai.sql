CREATE TABLE `ai_prices` (
	`model` text PRIMARY KEY NOT NULL,
	`input` real NOT NULL,
	`output` real NOT NULL,
	`cache_read` real,
	`cache_write` real,
	`last_edited_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ai_scores` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`value` real NOT NULL,
	`comment` text,
	`conversation_id` text,
	`trace_id` text,
	`span_id` text,
	`user` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_scores_created_idx` ON `ai_scores` (`created_at`);--> statement-breakpoint
CREATE INDEX `ai_scores_conversation_idx` ON `ai_scores` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_scores_trace_idx` ON `ai_scores` (`trace_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `datasets` ADD `ai_content` integer DEFAULT true NOT NULL;