CREATE TYPE "public"."account_notice_kind" AS ENUM('suspension', 'warning', 'reinstatement', 'appeal_reply');--> statement-breakpoint
CREATE TYPE "public"."appeal_status" AS ENUM('open', 'answered', 'closed');--> statement-breakpoint
CREATE TABLE "account_appeals" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"notice_id" uuid,
	"message" varchar(5000) NOT NULL,
	"status" "appeal_status" DEFAULT 'open' NOT NULL,
	"resolution" varchar(24),
	"replied_by" uuid,
	"replied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_notices" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "account_notice_kind" NOT NULL,
	"ground" varchar(40),
	"template_key" varchar(60),
	"subject" varchar(200) NOT NULL,
	"body" varchar(5000) NOT NULL,
	"email_status" varchar(16) DEFAULT 'skipped' NOT NULL,
	"sent_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "ban_ground" varchar(40);--> statement-breakpoint
ALTER TABLE "account_appeals" ADD CONSTRAINT "account_appeals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_notices" ADD CONSTRAINT "account_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_appeals_status_created_idx" ON "account_appeals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "account_appeals_user_created_idx" ON "account_appeals" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "account_notices_user_created_idx" ON "account_notices" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "admin_audit_log_target_user_idx" ON "admin_audit_log" USING btree ("target_user_id","created_at");--> statement-breakpoint
CREATE INDEX "admin_audit_log_workspace_idx" ON "admin_audit_log" USING btree ("workspace_id","created_at");