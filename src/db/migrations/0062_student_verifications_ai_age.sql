CREATE TYPE "public"."age_group" AS ENUM('adult', 'minor');--> statement-breakpoint
CREATE TYPE "public"."student_proof" AS ENUM('college_email', 'student_id');--> statement-breakpoint
CREATE TABLE "student_verifications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"email" varchar(254) NOT NULL,
	"account_email" varchar(254),
	"user_id" uuid,
	"proof" "student_proof" NOT NULL,
	"percent" integer NOT NULL,
	"discount_id" varchar(80),
	"verified_by" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "age_group" "age_group";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "age_group_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "student_verifications" ADD CONSTRAINT "student_verifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_verifications" ADD CONSTRAINT "student_verifications_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "student_verifications_email_uq" ON "student_verifications" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "student_verifications_account_email_idx" ON "student_verifications" USING btree (lower("account_email"));--> statement-breakpoint
CREATE INDEX "student_verifications_created_at_idx" ON "student_verifications" USING btree ("created_at");