-- Data model v0 (spec 0002). Drafted by drizzle-kit, then reviewed and extended by hand
-- (CLAUDE.md rule 13): the citext extension and the updated_at trigger are not
-- expressible in the Drizzle schema. Forward only: never edit after merge.
CREATE EXTENSION IF NOT EXISTS citext;--> statement-breakpoint
CREATE TABLE "clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"code" "citext" NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'onboarding' NOT NULL,
	"shipping_only" boolean DEFAULT false NOT NULL,
	"return_address" jsonb,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clients_org_id_code_key" UNIQUE("org_id","code"),
	CONSTRAINT "clients_id_org_id_key" UNIQUE("id","org_id"),
	CONSTRAINT "clients_status_check" CHECK (status IN ('onboarding', 'active', 'paused', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "org_counters" (
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"value" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_counters_pkey" PRIMARY KEY("org_id","name"),
	CONSTRAINT "org_counters_value_check" CHECK (value >= 0)
);
--> statement-breakpoint
CREATE TABLE "org_settings" (
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_settings_pkey" PRIMARY KEY("org_id","key")
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" "citext" NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizations_slug_key" UNIQUE("slug"),
	CONSTRAINT "organizations_status_check" CHECK (status IN ('active', 'suspended'))
);
--> statement-breakpoint
CREATE TABLE "user_scopes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"warehouse_id" uuid,
	"client_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_scopes_user_id_warehouse_id_key" UNIQUE("user_id","warehouse_id"),
	CONSTRAINT "user_scopes_user_id_client_id_key" UNIQUE("user_id","client_id"),
	CONSTRAINT "user_scopes_exactly_one_target" CHECK (num_nonnulls(warehouse_id, client_id) = 1)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" "citext" NOT NULL,
	"name" text NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'invited' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_key" UNIQUE("email"),
	CONSTRAINT "users_id_org_id_key" UNIQUE("id","org_id"),
	CONSTRAINT "users_role_check" CHECK (role IN ('admin', 'finance', 'supervisor', 'operator', 'client_admin', 'client_viewer')),
	CONSTRAINT "users_status_check" CHECK (status IN ('invited', 'active', 'disabled', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "warehouses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" "citext" NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"address" jsonb,
	"timezone" text DEFAULT 'America/New_York' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "warehouses_org_id_code_key" UNIQUE("org_id","code"),
	CONSTRAINT "warehouses_id_org_id_key" UNIQUE("id","org_id"),
	CONSTRAINT "warehouses_status_check" CHECK (status IN ('active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE "skus" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"sku" "citext" NOT NULL,
	"name" text NOT NULL,
	"barcode" text,
	"image_url" text,
	"weight_oz" numeric(10, 2),
	"length_in" numeric(8, 2),
	"width_in" numeric(8, 2),
	"height_in" numeric(8, 2),
	"status" text DEFAULT 'active' NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "skus_client_id_sku_key" UNIQUE("client_id","sku"),
	CONSTRAINT "skus_id_client_id_org_id_key" UNIQUE("id","client_id","org_id"),
	CONSTRAINT "skus_status_check" CHECK (status IN ('active', 'archived')),
	CONSTRAINT "skus_measures_non_negative" CHECK (weight_oz >= 0 AND length_in >= 0 AND width_in >= 0 AND height_in >= 0)
);
--> statement-breakpoint
CREATE TABLE "stores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"name" text NOT NULL,
	"shop_domain" "citext",
	"status" text DEFAULT 'active' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stores_id_client_id_org_id_key" UNIQUE("id","client_id","org_id"),
	CONSTRAINT "stores_channel_check" CHECK (channel IN ('shopify', 'manual')),
	CONSTRAINT "stores_status_check" CHECK (status IN ('active', 'paused', 'disconnected', 'archived')),
	CONSTRAINT "stores_shopify_needs_domain" CHECK (channel <> 'shopify' OR shop_domain IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"source_line_id" text,
	"sku_id" uuid,
	"external_sku" text,
	"title" text NOT NULL,
	"quantity" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_lines_order_id_line_no_key" UNIQUE("order_id","line_no"),
	CONSTRAINT "order_lines_quantity_check" CHECK (quantity > 0),
	CONSTRAINT "order_lines_line_no_check" CHECK (line_no >= 1)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"source" text NOT NULL,
	"source_id" text NOT NULL,
	"number" text NOT NULL,
	"order_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'NEW' NOT NULL,
	"channel_paid" boolean DEFAULT false NOT NULL,
	"channel_payment_status" text,
	"placed_at" timestamp with time zone NOT NULL,
	"service_promise" text,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"ship_to_name_enc" text,
	"ship_to_company_enc" text,
	"ship_to_address1_enc" text,
	"ship_to_address2_enc" text,
	"ship_to_city_enc" text,
	"ship_to_region_enc" text,
	"ship_to_postal_code_enc" text,
	"ship_to_email_enc" text,
	"ship_to_phone_enc" text,
	"ship_to_country" char(2) DEFAULT 'US' NOT NULL,
	"ship_to_name_bidx" text[] DEFAULT '{}'::text[] NOT NULL,
	"ship_to_email_bidx" text,
	"ship_to_phone_bidx" text,
	"ship_to_postal_code_bidx" text,
	"ship_to_city_bidx" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_store_id_source_id_key" UNIQUE("store_id","source_id"),
	CONSTRAINT "orders_id_client_id_org_id_key" UNIQUE("id","client_id","org_id"),
	CONSTRAINT "orders_source_check" CHECK (source IN ('shopify', 'csv', 'manual')),
	CONSTRAINT "orders_status_check" CHECK (status IN ('NEW', 'READY_TO_SHIP', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'ON_HOLD', 'AWAITING_STOCK', 'CANCELLED', 'PARTIALLY_SHIPPED', 'RETURN_IN_PROGRESS')),
	CONSTRAINT "orders_order_version_check" CHECK (order_version >= 1),
	CONSTRAINT "orders_ship_to_country_check" CHECK (ship_to_country ~ '^[A-Z]{2}$')
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"org_id" uuid NOT NULL,
	"command" text NOT NULL,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"response" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY("org_id","command","key"),
	CONSTRAINT "idempotency_keys_status_check" CHECK (status IN ('in_progress', 'completed'))
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processed_events" (
	"org_id" uuid NOT NULL,
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_events_pkey" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_counters" ADD CONSTRAINT "org_counters_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_settings" ADD CONSTRAINT "org_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_settings" ADD CONSTRAINT "org_settings_updated_by_fk" FOREIGN KEY ("updated_by","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_scopes" ADD CONSTRAINT "user_scopes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_scopes" ADD CONSTRAINT "user_scopes_user_fk" FOREIGN KEY ("user_id","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_scopes" ADD CONSTRAINT "user_scopes_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_scopes" ADD CONSTRAINT "user_scopes_client_fk" FOREIGN KEY ("client_id","org_id") REFERENCES "public"."clients"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_client_fk" FOREIGN KEY ("client_id","org_id") REFERENCES "public"."clients"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_client_fk" FOREIGN KEY ("client_id","org_id") REFERENCES "public"."clients"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_order_fk" FOREIGN KEY ("order_id","client_id","org_id") REFERENCES "public"."orders"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_sku_fk" FOREIGN KEY ("sku_id","client_id","org_id") REFERENCES "public"."skus"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_store_fk" FOREIGN KEY ("store_id","client_id","org_id") REFERENCES "public"."stores"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_client_fk" FOREIGN KEY ("client_id","org_id") REFERENCES "public"."clients"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "processed_events" ADD CONSTRAINT "processed_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "warehouses_one_default_per_org" ON "warehouses" USING btree ("org_id") WHERE is_default;--> statement-breakpoint
CREATE UNIQUE INDEX "skus_client_id_barcode_key" ON "skus" USING btree ("client_id","barcode") WHERE barcode IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "stores_shop_domain_key" ON "stores" USING btree ("shop_domain") WHERE shop_domain IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "stores_one_manual_per_client" ON "stores" USING btree ("client_id") WHERE channel = 'manual';--> statement-breakpoint
CREATE UNIQUE INDEX "order_lines_order_id_source_line_id_key" ON "order_lines" USING btree ("order_id","source_line_id") WHERE source_line_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "orders_org_status_placed_idx" ON "orders" USING btree ("org_id","status","placed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "orders_org_number_idx" ON "orders" USING btree ("org_id","number");--> statement-breakpoint
CREATE INDEX "orders_ship_to_name_bidx_idx" ON "orders" USING gin ("ship_to_name_bidx");--> statement-breakpoint
CREATE INDEX "orders_ship_to_email_bidx_idx" ON "orders" USING btree ("org_id","ship_to_email_bidx");--> statement-breakpoint
CREATE INDEX "orders_ship_to_phone_bidx_idx" ON "orders" USING btree ("org_id","ship_to_phone_bidx");--> statement-breakpoint
CREATE INDEX "orders_ship_to_postal_code_bidx_idx" ON "orders" USING btree ("org_id","ship_to_postal_code_bidx");--> statement-breakpoint
CREATE INDEX "orders_ship_to_city_bidx_idx" ON "orders" USING btree ("org_id","ship_to_city_bidx");--> statement-breakpoint
CREATE INDEX "outbox_unsent_idx" ON "outbox" USING btree ("occurred_at") WHERE sent_at IS NULL;--> statement-breakpoint
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER organizations_set_updated_at BEFORE UPDATE ON "organizations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER org_settings_set_updated_at BEFORE UPDATE ON "org_settings" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER org_counters_set_updated_at BEFORE UPDATE ON "org_counters" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER warehouses_set_updated_at BEFORE UPDATE ON "warehouses" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER clients_set_updated_at BEFORE UPDATE ON "clients" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER users_set_updated_at BEFORE UPDATE ON "users" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER user_scopes_set_updated_at BEFORE UPDATE ON "user_scopes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER stores_set_updated_at BEFORE UPDATE ON "stores" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER skus_set_updated_at BEFORE UPDATE ON "skus" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER orders_set_updated_at BEFORE UPDATE ON "orders" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER order_lines_set_updated_at BEFORE UPDATE ON "order_lines" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER idempotency_keys_set_updated_at BEFORE UPDATE ON "idempotency_keys" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
