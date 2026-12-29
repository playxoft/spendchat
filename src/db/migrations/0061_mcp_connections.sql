CREATE TYPE "public"."mcp_access" AS ENUM('read', 'write');--> statement-breakpoint
CREATE TYPE "public"."mcp_upload_target" AS ENUM('vault', 'attachment');--> statement-breakpoint
CREATE TABLE "mcp_activity" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"workspace_id" uuid,
	"tool" varchar(64) NOT NULL,
	"access" "mcp_access" NOT NULL,
	"ok" boolean NOT NULL,
	"error_code" varchar(40),
	"targets" jsonb,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"token_hash" text NOT NULL,
	"token_sealed" text NOT NULL,
	"workspace_id" uuid,
	"default_workspace_id" uuid,
	"access" "mcp_access" DEFAULT 'write' NOT NULL,
	"secret_issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_client" varchar(80),
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_daily_usage" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "mcp_daily_usage_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "mcp_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"connection_id" uuid NOT NULL,
	"workspace_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_upload_tickets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"token_hash" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"target" "mcp_upload_target" NOT NULL,
	"profile_id" uuid,
	"folder_id" uuid,
	"transaction_id" uuid,
	"file_name" varchar(255) NOT NULL,
	"content_type" varchar(120),
	"description" varchar(250),
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "promo_codes" ADD COLUMN "code_sealed" text;--> statement-breakpoint
ALTER TABLE "mcp_activity" ADD CONSTRAINT "mcp_activity_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_activity" ADD CONSTRAINT "mcp_activity_connection_id_mcp_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mcp_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_default_workspace_id_workspaces_id_fk" FOREIGN KEY ("default_workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_daily_usage" ADD CONSTRAINT "mcp_daily_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_sessions" ADD CONSTRAINT "mcp_sessions_connection_id_mcp_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mcp_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_sessions" ADD CONSTRAINT "mcp_sessions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_upload_tickets" ADD CONSTRAINT "mcp_upload_tickets_connection_id_mcp_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mcp_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_upload_tickets" ADD CONSTRAINT "mcp_upload_tickets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_activity_connection_created_idx" ON "mcp_activity" USING btree ("connection_id","created_at");--> statement-breakpoint
CREATE INDEX "mcp_activity_user_created_idx" ON "mcp_activity" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "mcp_activity_created_idx" ON "mcp_activity" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_connections_token_hash_uq" ON "mcp_connections" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "mcp_connections_user_idx" ON "mcp_connections" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "mcp_connections_workspace_idx" ON "mcp_connections" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "mcp_connections_default_workspace_idx" ON "mcp_connections" USING btree ("default_workspace_id");--> statement-breakpoint
CREATE INDEX "mcp_sessions_connection_idx" ON "mcp_sessions" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "mcp_sessions_workspace_idx" ON "mcp_sessions" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "mcp_sessions_updated_idx" ON "mcp_sessions" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_upload_tickets_token_hash_uq" ON "mcp_upload_tickets" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "mcp_upload_tickets_connection_idx" ON "mcp_upload_tickets" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "mcp_upload_tickets_workspace_idx" ON "mcp_upload_tickets" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "mcp_upload_tickets_expires_idx" ON "mcp_upload_tickets" USING btree ("expires_at");