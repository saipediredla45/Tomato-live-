ALTER TABLE "orders" ADD COLUMN "payment_status" text DEFAULT 'unpaid' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "paid_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "idx_orders_payment_status" ON "orders" USING btree ("payment_status","created_at");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "chk_order_valid_payment_status" CHECK ("orders"."payment_status" IN ('unpaid', 'pending', 'authorized', 'paid', 'failed', 'refunded'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "chk_order_payment_paid_requires_timestamp" CHECK ("orders"."payment_status" <> 'paid' OR "orders"."paid_at" IS NOT NULL);
