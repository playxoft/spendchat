CREATE TYPE "public"."student_application_status" AS ENUM('awaiting_email', 'in_review', 'approved', 'rejected', 'expired', 'withdrawn');--> statement-breakpoint
CREATE TABLE "student_applications" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"email" varchar(254) NOT NULL,
	"name" varchar(100) NOT NULL,
	"institution" varchar(150) NOT NULL,
	"period" "billing_period" NOT NULL,
	"proof" "student_proof" NOT NULL,
	"status" "student_application_status" DEFAULT 'awaiting_email' NOT NULL,
	"photo_key" varchar(200),
	"photo_type" varchar(20),
	"photo_bytes" integer,
	"token_hash" varchar(64),
	"token_expires_at" timestamp (3) with time zone,
	"confirmed_at" timestamp (3) with time zone,
	"decided_at" timestamp (3) with time zone,
	"decided_by" uuid,
	"reject_reason" varchar(20),
	"reject_note" varchar(500),
	"discount_id" varchar(80),
	"code_sealed" text,
	"verification_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "student_applications" ADD CONSTRAINT "student_applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_applications" ADD CONSTRAINT "student_applications_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_applications" ADD CONSTRAINT "student_applications_verification_id_student_verifications_id_fk" FOREIGN KEY ("verification_id") REFERENCES "public"."student_verifications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "student_applications_user_idx" ON "student_applications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "student_applications_email_idx" ON "student_applications" USING btree (lower("email"),"created_at");--> statement-breakpoint
CREATE INDEX "student_applications_status_idx" ON "student_applications" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "student_applications_token_uq" ON "student_applications" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "student_applications_open_uq" ON "student_applications" USING btree ("user_id") WHERE "student_applications"."status" in ('awaiting_email', 'in_review');