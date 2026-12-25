CREATE TYPE "public"."review_status" AS ENUM('queued', 'running', 'ready', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "public"."review_trigger" AS ENUM('asked', 'phase_end');--> statement-breakpoint
ALTER TYPE "public"."memory_kind" ADD VALUE 'goal';--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" serial PRIMARY KEY NOT NULL,
	"trigger" "review_trigger" NOT NULL,
	"plan_id" integer NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"label" text NOT NULL,
	"status" "review_status" DEFAULT 'queued' NOT NULL,
	"message_id" integer,
	"source_update_id" bigint,
	"claimed_at" timestamp with time zone,
	"called_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"result" jsonb,
	"error" text,
	"model" text,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_usd" numeric(8, 4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "reviews_source_update_id_unique" UNIQUE("source_update_id")
);
--> statement-breakpoint
ALTER TABLE "reviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reviews_open_asked_unique" ON "reviews" USING btree ("trigger") WHERE "reviews"."trigger" = 'asked' AND "reviews"."status" IN ('queued', 'running', 'ready');--> statement-breakpoint
CREATE UNIQUE INDEX "reviews_phase_end_unique" ON "reviews" USING btree ("plan_id","from_date","to_date") WHERE "reviews"."trigger" = 'phase_end';