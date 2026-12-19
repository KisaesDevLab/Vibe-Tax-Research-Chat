ALTER TABLE "models" ALTER COLUMN "web_fetch_unit_cost" SET DEFAULT '0';--> statement-breakpoint
ALTER TABLE "primary_source_consultations" ADD COLUMN "sources" jsonb;--> statement-breakpoint
-- Anthropic bills web_fetch only for tokens. The old 0.01 rate never mattered
-- while the fetch count was stuck at 0; now that fetches are counted it would
-- overcharge every turn. Rows an admin set to another rate are left alone.
UPDATE "models"
   SET "web_fetch_unit_cost" = '0',
       "updated_at" = now()
 WHERE "web_fetch_unit_cost" = 0.01;
