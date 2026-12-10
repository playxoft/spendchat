CREATE TYPE "public"."plan_grant_source" AS ENUM('admin', 'code');--> statement-breakpoint
CREATE TABLE "admin_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"admin_user_id" uuid NOT NULL,
	"action" text NOT NULL,
	"workspace_id" uuid,
	"target_user_id" uuid,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plan_grants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"plan" "workspace_plan" NOT NULL,
	"source" "plan_grant_source" NOT NULL,
	"promo_code_id" uuid,
	"redeemed_by_user_id" uuid,
	"granted_by_user_id" uuid,
	"note" text,
	"ends_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plan_grants_plan_ck" CHECK ("plan_grants"."plan" <> 'free'),
	CONSTRAINT "plan_grants_source_ck" CHECK (("plan_grants"."source" = 'code') = ("plan_grants"."promo_code_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "promo_codes" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"code_hash" text NOT NULL,
	"code_hint" text NOT NULL,
	"plan" "workspace_plan" NOT NULL,
	"duration_days" integer,
	"max_redemptions" integer NOT NULL,
	"redemptions" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"note" text,
	"created_by_user_id" uuid NOT NULL,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promo_codes_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "promo_codes_plan_ck" CHECK ("promo_codes"."plan" <> 'free'),
	CONSTRAINT "promo_codes_duration_ck" CHECK ("promo_codes"."duration_days" is null or "promo_codes"."duration_days" > 0),
	CONSTRAINT "promo_codes_redemptions_ck" CHECK ("promo_codes"."max_redemptions" > 0 and "promo_codes"."redemptions" >= 0 and "promo_codes"."redemptions" <= "promo_codes"."max_redemptions")
);
--> statement-breakpoint
ALTER TABLE "plan_grants" ADD CONSTRAINT "plan_grants_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_grants" ADD CONSTRAINT "plan_grants_promo_code_id_promo_codes_id_fk" FOREIGN KEY ("promo_code_id") REFERENCES "public"."promo_codes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_grants" ADD CONSTRAINT "plan_grants_redeemed_by_user_id_users_id_fk" FOREIGN KEY ("redeemed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_audit_log_created_idx" ON "admin_audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "plan_grants_workspace_idx" ON "plan_grants" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "plan_grants_ends_idx" ON "plan_grants" USING btree ("ends_at") WHERE "plan_grants"."ends_at" is not null and "plan_grants"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_grants_code_workspace_uq" ON "plan_grants" USING btree ("promo_code_id","workspace_id") WHERE "plan_grants"."promo_code_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "plan_grants_code_redeemer_uq" ON "plan_grants" USING btree ("promo_code_id","redeemed_by_user_id") WHERE "plan_grants"."promo_code_id" is not null;