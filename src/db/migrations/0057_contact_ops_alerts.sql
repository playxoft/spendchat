CREATE TYPE "public"."contact_reason" AS ENUM('general', 'support', 'billing', 'enterprise', 'partnership', 'contract', 'privacy', 'security', 'press', 'feedback', 'other');--> statement-breakpoint
CREATE TYPE "public"."contact_status" AS ENUM('new', 'replied', 'closed', 'spam');--> statement-breakpoint
CREATE TABLE "contact_messages" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" varchar(120) NOT NULL,
	"email" varchar(254) NOT NULL,
	"company" varchar(160),
	"reason" "contact_reason" DEFAULT 'general' NOT NULL,
	"subject" varchar(160) NOT NULL,
	"message" varchar(5000) NOT NULL,
	"user_id" uuid,
	"ip_hash" text,
	"status" "contact_status" DEFAULT 'new' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_alert_log" (
	"key" varchar(200) PRIMARY KEY NOT NULL,
	"last_sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"suppressed" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "contact_messages_created_idx" ON "contact_messages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "contact_messages_ip_created_idx" ON "contact_messages" USING btree ("ip_hash","created_at");