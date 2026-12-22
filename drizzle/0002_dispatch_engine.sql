CREATE TABLE "dispatch_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dispatch_event_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"rider_id" uuid,
	"offer_id" uuid,
	"event_type" text NOT NULL,
	"worker_id" text DEFAULT '' NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order_dispatch_events" DROP CONSTRAINT "chk_dispatch_event_status";--> statement-breakpoint
ALTER TABLE "order_dispatch_events" ADD COLUMN "max_attempts" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_dispatch_events" ADD COLUMN "locked_by" text;--> statement-breakpoint
ALTER TABLE "order_dispatch_events" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "order_dispatch_events" ADD COLUMN "next_run_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "dispatch_logs" ADD CONSTRAINT "dispatch_logs_dispatch_event_id_order_dispatch_events_id_fk" FOREIGN KEY ("dispatch_event_id") REFERENCES "public"."order_dispatch_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_logs" ADD CONSTRAINT "dispatch_logs_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_logs" ADD CONSTRAINT "dispatch_logs_rider_id_rider_profiles_id_fk" FOREIGN KEY ("rider_id") REFERENCES "public"."rider_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_logs" ADD CONSTRAINT "dispatch_logs_offer_id_rider_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."rider_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_dispatch_logs_order_time" ON "dispatch_logs" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_dispatch_logs_event_time" ON "dispatch_logs" USING btree ("dispatch_event_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_dispatch_events_claim" ON "order_dispatch_events" USING btree ("status","next_run_at","scheduled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_pending_offer_per_order" ON "rider_offers" USING btree ("order_id") WHERE "rider_offers"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "order_dispatch_events" ADD CONSTRAINT "chk_dispatch_event_max_attempts_pos" CHECK ("order_dispatch_events"."max_attempts" >= 1);--> statement-breakpoint
ALTER TABLE "order_dispatch_events" ADD CONSTRAINT "chk_dispatch_event_status" CHECK ("order_dispatch_events"."status" IN ('PENDING', 'PROCESSING', 'AWAITING_RESPONSE', 'DISPATCHED', 'EXHAUSTED', 'CANCELLED', 'FAILED'));--> statement-breakpoint
ALTER TABLE "rider_offers" ADD CONSTRAINT "chk_offer_valid_status" CHECK ("rider_offers"."status" IN ('pending', 'accepted', 'rejected', 'expired', 'cancelled'));