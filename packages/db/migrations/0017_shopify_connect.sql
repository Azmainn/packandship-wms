-- Spec 0022 (Shopify connect, matching and the area rule), AC-1 and AC-7. Drafted by drizzle-kit,
-- then completed by hand: the locks, grants, policies, the list for the token job and the fix of
-- existing orders. Forward only (CLAUDE.md rule 13).

-- 0. It rewrites checks on `orders`, `order_events` and `order_notes` and changes orders, so it
-- takes the lock every order writer takes first, and gives up after 10 seconds. Why: 0013.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE orders IN EXCLUSIVE MODE;--> statement-breakpoint
-- 1. The tables, columns, checks and indexes, as drizzle-kit wrote them.
CREATE TABLE "exceptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"order_id" uuid,
	"kind" text NOT NULL,
	"source_ref" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"times_seen" integer DEFAULT 1 NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	CONSTRAINT "exceptions_kind_check" CHECK (kind IN ('store_sync_failed', 'store_disconnected', 'order_unreadable', 'webhook_dead', 'items_changed_in_store')),
	CONSTRAINT "exceptions_details_object" CHECK (jsonb_typeof(details) = 'object'),
	CONSTRAINT "exceptions_times_seen_check" CHECK (times_seen >= 1),
	CONSTRAINT "exceptions_resolved_by_has_time" CHECK (resolved_by IS NULL OR resolved_at IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "sku_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"external_product_id" text NOT NULL,
	"external_variant_id" text NOT NULL,
	"external_sku" text,
	"title" text NOT NULL,
	"image_url" text,
	"sku_id" uuid,
	"matched_by" uuid,
	"matched_at" timestamp with time zone,
	"auto_match" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sku_mappings_store_id_external_variant_id_key" UNIQUE("store_id","external_variant_id"),
	CONSTRAINT "sku_mappings_match_has_time" CHECK ((sku_id IS NULL) = (matched_at IS NULL)),
	CONSTRAINT "sku_mappings_matched_by_has_sku" CHECK (matched_by IS NULL OR sku_id IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "store_connections" (
	"store_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"app_client_id" text NOT NULL,
	"app_secret_enc" text NOT NULL,
	"access_token_enc" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_enc" text,
	"refresh_token_expires_at" timestamp with time zone,
	"granted_scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"api_version" text,
	"external_shop_id" text,
	"connect_state_hash" text,
	"connect_state_expires_at" timestamp with time zone,
	"connected_at" timestamp with time zone,
	"connected_by" uuid,
	"last_error_code" text,
	"last_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_connections_tokens_together" CHECK (num_nonnulls(access_token_enc, access_token_expires_at, refresh_token_enc, refresh_token_expires_at) IN (0, 4)),
	CONSTRAINT "store_connections_state_together" CHECK (num_nonnulls(connect_state_hash, connect_state_expires_at) IN (0, 2)),
	CONSTRAINT "store_connections_error_together" CHECK (num_nonnulls(last_error_code, last_error_at) IN (0, 2))
);
--> statement-breakpoint
CREATE TABLE "sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"from_date" date,
	"status" text DEFAULT 'running' NOT NULL,
	"cursor" text,
	"seen" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"already_there" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"refused" integer DEFAULT 0 NOT NULL,
	"unreadable" integer DEFAULT 0 NOT NULL,
	"started_by" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_runs_kind_check" CHECK (kind IN ('backfill', 'poll', 'manual', 'products')),
	CONSTRAINT "sync_runs_status_check" CHECK (status IN ('running', 'done', 'failed')),
	CONSTRAINT "sync_runs_backfill_has_date" CHECK (kind <> 'backfill' OR from_date IS NOT NULL),
	CONSTRAINT "sync_runs_finished_has_time" CHECK ((status = 'running') = (finished_at IS NULL)),
	CONSTRAINT "sync_runs_failed_has_code" CHECK ((status = 'failed') = (error_code IS NOT NULL)),
	CONSTRAINT "sync_runs_counts_check" CHECK (least(seen, created, already_there, skipped, refused, unreadable) >= 0)
);
--> statement-breakpoint
ALTER TABLE "order_events" DROP CONSTRAINT "order_events_blockers_check";--> statement-breakpoint
ALTER TABLE "order_notes" DROP CONSTRAINT "order_notes_type_check";--> statement-breakpoint
ALTER TABLE "orders" DROP CONSTRAINT "orders_readiness_blockers_check";--> statement-breakpoint
ALTER TABLE "warehouses" ADD COLUMN "country" char(2) DEFAULT 'US' NOT NULL;--> statement-breakpoint
ALTER TABLE "order_lines" ADD COLUMN "external_variant_id" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "channel_hold" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "channel_address_hash" text;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_store_fk" FOREIGN KEY ("store_id","client_id","org_id") REFERENCES "public"."stores"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_order_fk" FOREIGN KEY ("order_id","client_id","org_id") REFERENCES "public"."orders"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exceptions" ADD CONSTRAINT "exceptions_resolved_by_fk" FOREIGN KEY ("resolved_by","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sku_mappings" ADD CONSTRAINT "sku_mappings_store_fk" FOREIGN KEY ("store_id","client_id","org_id") REFERENCES "public"."stores"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sku_mappings" ADD CONSTRAINT "sku_mappings_sku_fk" FOREIGN KEY ("sku_id","client_id","org_id") REFERENCES "public"."skus"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sku_mappings" ADD CONSTRAINT "sku_mappings_matched_by_fk" FOREIGN KEY ("matched_by","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_connections" ADD CONSTRAINT "store_connections_store_fk" FOREIGN KEY ("store_id","client_id","org_id") REFERENCES "public"."stores"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_connections" ADD CONSTRAINT "store_connections_connected_by_fk" FOREIGN KEY ("connected_by","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_store_fk" FOREIGN KEY ("store_id","client_id","org_id") REFERENCES "public"."stores"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_started_by_fk" FOREIGN KEY ("started_by","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "exceptions_one_open_key" ON "exceptions" USING btree ("kind","store_id","source_ref") WHERE resolved_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "sync_runs_one_running_per_store" ON "sync_runs" USING btree ("store_id") WHERE status = 'running';--> statement-breakpoint
CREATE INDEX "order_lines_unmatched_variant_idx" ON "order_lines" USING btree ("external_variant_id","order_id") WHERE external_variant_id IS NOT NULL AND sku_id IS NULL;--> statement-breakpoint
CREATE INDEX "orders_outside_area_idx" ON "orders" USING btree ("org_id","placed_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE 'outside_area' = ANY (readiness_blockers);--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_country_check" CHECK (country ~ '^[A-Z]{2}$');--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_blockers_check" CHECK (blockers <@ ARRAY['outside_area', 'unpaid', 'channel_hold', 'address_incomplete', 'sku_unmapped', 'client_inactive', 'stock_pending', 'stock_short']::text[]);--> statement-breakpoint
ALTER TABLE "order_notes" ADD CONSTRAINT "order_notes_type_check" CHECK (type IN ('internal', 'customer_issue', 'ok_to_dispatch', 'hold_reason', 'cancellation_request', 'cancellation', 'channel_note'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_readiness_blockers_check" CHECK (readiness_blockers <@ ARRAY['outside_area', 'unpaid', 'channel_hold', 'address_incomplete', 'sku_unmapped', 'client_inactive', 'stock_pending', 'stock_short']::text[]);--> statement-breakpoint
-- 2. Kept current like every other table that has the column. On `sync_runs` it is the time of
-- the run's last progress.
CREATE TRIGGER store_connections_set_updated_at BEFORE UPDATE ON store_connections
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER sku_mappings_set_updated_at BEFORE UPDATE ON sku_mappings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER sync_runs_set_updated_at BEFORE UPDATE ON sync_runs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- 3. Who sees what. The keys and tokens of a store are never a client user's business, also not
-- as ciphertext. The function sits in a SELECT so it runs once per statement.
ALTER TABLE store_connections ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY store_connections_app ON store_connections FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id)
         AND NOT (SELECT app.viewer_is_client()))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id)
              AND NOT (SELECT app.viewer_is_client()));--> statement-breakpoint
ALTER TABLE sku_mappings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY sku_mappings_app ON sku_mappings FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
ALTER TABLE sync_runs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY sync_runs_app ON sync_runs FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
ALTER TABLE exceptions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY exceptions_app ON exceptions FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
-- A row never moves to another org, client, store, variant or kind. No DELETE and no TRUNCATE.
GRANT SELECT, INSERT, UPDATE (app_client_id, app_secret_enc, access_token_enc,
  access_token_expires_at, refresh_token_enc, refresh_token_expires_at, granted_scopes,
  api_version, external_shop_id, connect_state_hash, connect_state_expires_at, connected_at,
  connected_by, last_error_code, last_error_at) ON store_connections TO pns_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (external_product_id, external_sku, title, image_url, sku_id,
  matched_by, matched_at, auto_match, last_seen_at) ON sku_mappings TO pns_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (status, cursor, seen, created, already_there, skipped, refused,
  unreadable, finished_at, error_code) ON sync_runs TO pns_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (order_id, details, last_seen_at, times_seen, resolved_at,
  resolved_by) ON exceptions TO pns_app;--> statement-breakpoint
-- 4. The stores whose refresh token ends before a time, over every org, after the given store:
-- ids only, and none of an archived client, whose access may end. Run by the daily token job as pns_relay, and never by the app login, because it
-- reads across orgs (like app.orders_to_settle).
CREATE FUNCTION app.store_tokens_to_renew(p_before timestamptz, p_after_store_id uuid, p_limit integer)
  RETURNS TABLE (org_id uuid, client_id uuid, store_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT c.org_id, c.client_id, c.store_id
    FROM public.store_connections c
    JOIN public.stores s ON s.id = c.store_id
    JOIN public.clients k ON k.id = c.client_id
   WHERE c.refresh_token_expires_at < p_before AND s.status IN ('active', 'paused')
     AND k.status <> 'archived'
     AND (p_after_store_id IS NULL OR c.store_id > p_after_store_id)
   ORDER BY c.store_id LIMIT least(coalesce(p_limit, 100), 1000)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.store_tokens_to_renew(timestamptz, uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.store_tokens_to_renew(timestamptz, uuid, integer) TO pns_relay;--> statement-breakpoint
-- 5. AC-7: an order for another country said "Address incomplete". Its address has no problem we
-- can know of: it is outside the warehouse's area. No status, version or history changes: such
-- an order waits in New (or On hold) before and after.
UPDATE orders o
   SET address_problems = '{}',
       readiness_blockers = CASE WHEN 'address_incomplete' = ANY (o.readiness_blockers)
         THEN array_prepend('outside_area', array_remove(o.readiness_blockers, 'address_incomplete'))
         ELSE o.readiness_blockers END
  FROM warehouses w
 WHERE w.id = o.warehouse_id AND w.country <> o.ship_to_country
   AND (cardinality(o.address_problems) > 0 OR 'address_incomplete' = ANY (o.readiness_blockers));--> statement-breakpoint
-- 6. Later migrations of the same batch wait for their locks as long as they did before.
SET LOCAL lock_timeout TO DEFAULT;
