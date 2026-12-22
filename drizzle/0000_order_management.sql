CREATE TABLE "customer_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"default_address_line" text DEFAULT '' NOT NULL,
	"default_city" text DEFAULT '' NOT NULL,
	"default_postal_code" text DEFAULT '' NOT NULL,
	"default_latitude" numeric(9, 6),
	"default_longitude" numeric(9, 6),
	"delivery_instructions" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_profiles_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "chk_customer_lat_range" CHECK ("customer_profiles"."default_latitude" IS NULL OR ("customer_profiles"."default_latitude" >= -90 AND "customer_profiles"."default_latitude" <= 90)),
	CONSTRAINT "chk_customer_lng_range" CHECK ("customer_profiles"."default_longitude" IS NULL OR ("customer_profiles"."default_longitude" >= -180 AND "customer_profiles"."default_longitude" <= 180))
);
--> statement-breakpoint
CREATE TABLE "food_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"category_id" uuid,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"category" text NOT NULL,
	"image_url" text DEFAULT '' NOT NULL,
	"price" numeric(10, 2) NOT NULL,
	"is_vegetarian" boolean DEFAULT false NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"preparation_time_minutes" integer DEFAULT 15 NOT NULL,
	"display_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_food_item_price_positive" CHECK ("food_items"."price" > 0),
	CONSTRAINT "chk_food_item_prep_time_positive" CHECK ("food_items"."preparation_time_minutes" >= 1),
	CONSTRAINT "chk_food_item_display_order_nonneg" CHECK ("food_items"."display_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "menu_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"display_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_menu_category_order_nonneg" CHECK ("menu_categories"."display_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "order_dispatch_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"event_type" text DEFAULT 'RIDER_DISPATCH_REQUESTED' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"payload" jsonb NOT NULL,
	"last_error" text DEFAULT '' NOT NULL,
	"scheduled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_dispatch_event_status" CHECK ("order_dispatch_events"."status" IN ('PENDING', 'PROCESSING', 'DISPATCHED', 'FAILED')),
	CONSTRAINT "chk_dispatch_event_attempts_nonneg" CHECK ("order_dispatch_events"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"food_item_id" uuid NOT NULL,
	"item_name_snapshot" text NOT NULL,
	"unit_price_snapshot" numeric(10, 2) NOT NULL,
	"quantity" integer NOT NULL,
	"line_total" numeric(10, 2) NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_order_item_qty_positive" CHECK ("order_items"."quantity" >= 1),
	CONSTRAINT "chk_order_item_prices_positive" CHECK ("order_items"."unit_price_snapshot" > 0 AND "order_items"."line_total" > 0)
);
--> statement-breakpoint
CREATE TABLE "order_status_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"from_status" text DEFAULT '' NOT NULL,
	"to_status" text NOT NULL,
	"changed_by_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_number" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"restaurant_id" uuid NOT NULL,
	"assigned_rider_id" uuid,
	"idempotency_key" text,
	"idempotency_request_hash" text,
	"status" text DEFAULT 'PLACED' NOT NULL,
	"delivery_address" text NOT NULL,
	"delivery_city" text NOT NULL,
	"delivery_postal_code" text NOT NULL,
	"delivery_latitude" numeric(9, 6) NOT NULL,
	"delivery_longitude" numeric(9, 6) NOT NULL,
	"special_instructions" text DEFAULT '' NOT NULL,
	"subtotal_amount" numeric(10, 2) NOT NULL,
	"delivery_fee" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"tax_amount" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"discount_amount" numeric(10, 2) DEFAULT '0.00' NOT NULL,
	"total_amount" numeric(10, 2) NOT NULL,
	"confirmed_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"ready_at" timestamp with time zone,
	"picked_up_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancellation_reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_order_number_unique" UNIQUE("order_number"),
	CONSTRAINT "chk_order_valid_status" CHECK ("orders"."status" IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
	CONSTRAINT "chk_order_amounts_nonneg" CHECK ("orders"."subtotal_amount" >= 0 AND "orders"."delivery_fee" >= 0 AND "orders"."tax_amount" >= 0 AND "orders"."discount_amount" >= 0 AND "orders"."total_amount" >= 0),
	CONSTRAINT "chk_order_delivery_coords" CHECK ("orders"."delivery_latitude" >= -90 AND "orders"."delivery_latitude" <= 90 AND "orders"."delivery_longitude" >= -180 AND "orders"."delivery_longitude" <= 180),
	CONSTRAINT "chk_order_rider_required_when_assigned" CHECK ("orders"."status" NOT IN ('PICKED_UP', 'DELIVERED') OR "orders"."assigned_rider_id" IS NOT NULL),
	CONSTRAINT "chk_order_delivered_requires_timestamp" CHECK ("orders"."status" <> 'DELIVERED' OR "orders"."delivered_at" IS NOT NULL),
	CONSTRAINT "chk_order_cancelled_requires_timestamp" CHECK ("orders"."status" <> 'CANCELLED' OR "orders"."cancelled_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "payment_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_id" uuid,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"signature_verified" boolean DEFAULT false NOT NULL,
	"processing_status" text DEFAULT 'received' NOT NULL,
	"error_message" text DEFAULT '' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"provider" text DEFAULT 'cash_on_delivery' NOT NULL,
	"provider_payment_id" text DEFAULT '' NOT NULL,
	"idempotency_key" text NOT NULL,
	"amount" numeric(10, 2) NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"failure_code" text DEFAULT '' NOT NULL,
	"failure_reason" text DEFAULT '' NOT NULL,
	"captured_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "chk_payment_amount_positive" CHECK ("payments"."amount" > 0),
	CONSTRAINT "chk_payment_captured_requires_timestamp" CHECK ("payments"."status" <> 'captured' OR "payments"."captured_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "restaurants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"cuisine" text DEFAULT 'Kitchen' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"image_url" text DEFAULT '' NOT NULL,
	"phone_number" text DEFAULT '' NOT NULL,
	"address_line" text NOT NULL,
	"city" text NOT NULL,
	"postal_code" text NOT NULL,
	"latitude" numeric(9, 6) NOT NULL,
	"longitude" numeric(9, 6) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_open" boolean DEFAULT true NOT NULL,
	"avg_prep_time_minutes" integer DEFAULT 25 NOT NULL,
	"delivery_fee" numeric(10, 2) DEFAULT '3.50' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "restaurants_slug_unique" UNIQUE("slug"),
	CONSTRAINT "chk_restaurant_lat_range" CHECK ("restaurants"."latitude" >= -90 AND "restaurants"."latitude" <= 90),
	CONSTRAINT "chk_restaurant_lng_range" CHECK ("restaurants"."longitude" >= -180 AND "restaurants"."longitude" <= 180),
	CONSTRAINT "chk_restaurant_prep_time_positive" CHECK ("restaurants"."avg_prep_time_minutes" >= 1),
	CONSTRAINT "chk_restaurant_delivery_fee_nonneg" CHECK ("restaurants"."delivery_fee" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rider_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rider_id" uuid NOT NULL,
	"order_id" uuid,
	"latitude" numeric(9, 6) NOT NULL,
	"longitude" numeric(9, 6) NOT NULL,
	"heading" numeric(5, 2),
	"speed_kmh" numeric(6, 2),
	"accuracy_meters" numeric(7, 2),
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_rider_loc_coords" CHECK ("rider_locations"."latitude" >= -90 AND "rider_locations"."latitude" <= 90 AND "rider_locations"."longitude" >= -180 AND "rider_locations"."longitude" <= 180),
	CONSTRAINT "chk_rider_loc_heading_range" CHECK ("rider_locations"."heading" IS NULL OR ("rider_locations"."heading" >= 0 AND "rider_locations"."heading" <= 360)),
	CONSTRAINT "chk_rider_loc_speed_nonneg" CHECK ("rider_locations"."speed_kmh" IS NULL OR "rider_locations"."speed_kmh" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rider_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"rider_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"responded_at" timestamp with time zone,
	"estimated_distance_km" numeric(6, 2),
	"payout_amount" numeric(10, 2),
	"rejection_reason" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_offer_expires_after_offered" CHECK ("rider_offers"."expires_at" > "rider_offers"."offered_at"),
	CONSTRAINT "chk_offer_responded_after_offered" CHECK ("rider_offers"."responded_at" IS NULL OR "rider_offers"."responded_at" >= "rider_offers"."offered_at")
);
--> statement-breakpoint
CREATE TABLE "rider_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"vehicle_type" text DEFAULT 'scooter' NOT NULL,
	"vehicle_number" text DEFAULT '' NOT NULL,
	"license_number" text,
	"is_online" boolean DEFAULT false NOT NULL,
	"availability_status" text DEFAULT 'offline' NOT NULL,
	"max_active_orders" integer DEFAULT 2 NOT NULL,
	"current_active_orders" integer DEFAULT 0 NOT NULL,
	"last_location_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rider_profiles_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "rider_profiles_license_number_unique" UNIQUE("license_number"),
	CONSTRAINT "chk_rider_max_orders_positive" CHECK ("rider_profiles"."max_active_orders" >= 1),
	CONSTRAINT "chk_rider_current_orders_nonneg" CHECK ("rider_profiles"."current_active_orders" >= 0),
	CONSTRAINT "chk_rider_within_capacity" CHECK ("rider_profiles"."current_active_orders" <= "rider_profiles"."max_active_orders"),
	CONSTRAINT "chk_rider_available_requires_online_capacity" CHECK ("rider_profiles"."availability_status" <> 'available' OR ("rider_profiles"."is_online" = true AND "rider_profiles"."current_active_orders" < "rider_profiles"."max_active_orders"))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uid" text NOT NULL,
	"email" text NOT NULL,
	"phone_number" text,
	"full_name" text NOT NULL,
	"role" text DEFAULT 'CUSTOMER' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_verified" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_uid_unique" UNIQUE("uid"),
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_phone_number_unique" UNIQUE("phone_number"),
	CONSTRAINT "chk_users_valid_role" CHECK ("users"."role" IN ('CUSTOMER', 'RIDER', 'RESTAURANT', 'ADMIN'))
);
--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_items" ADD CONSTRAINT "food_items_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "food_items" ADD CONSTRAINT "food_items_category_id_menu_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."menu_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_dispatch_events" ADD CONSTRAINT "order_dispatch_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_food_item_id_food_items_id_fk" FOREIGN KEY ("food_item_id") REFERENCES "public"."food_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_changed_by_id_users_id_fk" FOREIGN KEY ("changed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_assigned_rider_id_rider_profiles_id_fk" FOREIGN KEY ("assigned_rider_id") REFERENCES "public"."rider_profiles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_webhook_events" ADD CONSTRAINT "payment_webhook_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_customer_id_users_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restaurants" ADD CONSTRAINT "restaurants_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_locations" ADD CONSTRAINT "rider_locations_rider_id_rider_profiles_id_fk" FOREIGN KEY ("rider_id") REFERENCES "public"."rider_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_locations" ADD CONSTRAINT "rider_locations_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_offers" ADD CONSTRAINT "rider_offers_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_offers" ADD CONSTRAINT "rider_offers_rider_id_rider_profiles_id_fk" FOREIGN KEY ("rider_id") REFERENCES "public"."rider_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_profiles" ADD CONSTRAINT "rider_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_customer_profiles_city" ON "customer_profiles" USING btree ("default_city");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_food_item_name_per_restaurant" ON "food_items" USING btree ("restaurant_id","name");--> statement-breakpoint
CREATE INDEX "idx_food_items_restaurant_avail" ON "food_items" USING btree ("restaurant_id","is_available");--> statement-breakpoint
CREATE INDEX "idx_food_items_restaurant_category" ON "food_items" USING btree ("restaurant_id","category");--> statement-breakpoint
CREATE INDEX "idx_food_items_category_id" ON "food_items" USING btree ("category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_menu_category_name_per_restaurant" ON "menu_categories" USING btree ("restaurant_id","name");--> statement-breakpoint
CREATE INDEX "idx_menu_categories_restaurant_order" ON "menu_categories" USING btree ("restaurant_id","display_order");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_dispatch_event_per_order_type" ON "order_dispatch_events" USING btree ("order_id","event_type");--> statement-breakpoint
CREATE INDEX "idx_dispatch_events_status_scheduled" ON "order_dispatch_events" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_order_item_food_per_order" ON "order_items" USING btree ("order_id","food_item_id");--> statement-breakpoint
CREATE INDEX "idx_order_items_order" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_order_history_order_time" ON "order_status_history" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_order_history_to_status" ON "order_status_history" USING btree ("to_status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_orders_customer_idempotency" ON "orders" USING btree ("customer_id","idempotency_key") WHERE "orders"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_orders_customer_created" ON "orders" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_orders_restaurant_status" ON "orders" USING btree ("restaurant_id","status");--> statement-breakpoint
CREATE INDEX "idx_orders_rider_status" ON "orders" USING btree ("assigned_rider_id","status");--> statement-breakpoint
CREATE INDEX "idx_orders_status_created" ON "orders" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_webhook_provider_event_id" ON "payment_webhook_events" USING btree ("provider","event_id");--> statement-breakpoint
CREATE INDEX "idx_webhook_provider_type_time" ON "payment_webhook_events" USING btree ("provider","event_type","received_at");--> statement-breakpoint
CREATE INDEX "idx_webhook_status_time" ON "payment_webhook_events" USING btree ("processing_status","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_active_payment_per_order" ON "payments" USING btree ("order_id") WHERE "payments"."status" IN ('pending', 'authorized', 'captured');--> statement-breakpoint
CREATE UNIQUE INDEX "uq_provider_payment_ref" ON "payments" USING btree ("provider","provider_payment_id") WHERE "payments"."provider_payment_id" <> '';--> statement-breakpoint
CREATE INDEX "idx_payment_order_status" ON "payments" USING btree ("order_id","status");--> statement-breakpoint
CREATE INDEX "idx_payment_customer_created" ON "payments" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_restaurants_city_status" ON "restaurants" USING btree ("city","is_active","is_open");--> statement-breakpoint
CREATE INDEX "idx_restaurants_owner" ON "restaurants" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "idx_rider_loc_rider_time" ON "rider_locations" USING btree ("rider_id","recorded_at");--> statement-breakpoint
CREATE INDEX "idx_rider_loc_order_time" ON "rider_locations" USING btree ("order_id","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_accepted_offer_per_order" ON "rider_offers" USING btree ("order_id") WHERE "rider_offers"."status" = 'accepted';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_pending_offer_per_order_rider" ON "rider_offers" USING btree ("order_id","rider_id") WHERE "rider_offers"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_offer_rider_status_time" ON "rider_offers" USING btree ("rider_id","status","offered_at");--> statement-breakpoint
CREATE INDEX "idx_offer_order_status" ON "rider_offers" USING btree ("order_id","status");--> statement-breakpoint
CREATE INDEX "idx_rider_online_status" ON "rider_profiles" USING btree ("is_online","availability_status");--> statement-breakpoint
CREATE INDEX "idx_rider_status_capacity" ON "rider_profiles" USING btree ("availability_status","current_active_orders");--> statement-breakpoint
CREATE INDEX "idx_users_role_active" ON "users" USING btree ("role","is_active");