ALTER TABLE "weekly_metrics" DROP CONSTRAINT "weekly_metrics_week_metric_unique";--> statement-breakpoint
ALTER TABLE "weekly_metrics" ADD COLUMN "plan_id" integer;--> statement-breakpoint
-- Backfill: every existing metric belongs to the first plan.
UPDATE "weekly_metrics" SET "plan_id" = (SELECT "id" FROM "plans" ORDER BY "start_date", "id" LIMIT 1);--> statement-breakpoint
ALTER TABLE "weekly_metrics" ALTER COLUMN "plan_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "day_focus" jsonb;--> statement-breakpoint
ALTER TABLE "weekly_metrics" ADD CONSTRAINT "weekly_metrics_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_metrics" ADD CONSTRAINT "weekly_metrics_plan_week_metric_unique" UNIQUE("plan_id","plan_week","metric");