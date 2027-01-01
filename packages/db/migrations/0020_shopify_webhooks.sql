-- Spec 0026 PR 1 (Shopify webhooks, polling and reconciliation). Drafted by drizzle-kit, then
-- ordered and completed by hand: the lock, the policy, the grants and the three functions. Forward
-- only (CLAUDE.md rule 13). It adds a table and four columns, widens one check, and changes no
-- stored row.

-- 0. It changes `orders` and a check on `order_events`, so it takes the lock every order writer
-- takes first, and gives up after 10 seconds: then nothing is applied, the old version keeps
-- serving, and the deploy can run again. Why: 0013.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE orders IN EXCLUSIVE MODE;--> statement-breakpoint
-- 1. The messages of the stores, once per webhook id.
CREATE TABLE "webhook_inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"webhook_id" text NOT NULL,
	"event_id" text,
	"topic" text NOT NULL,
	"triggered_at" timestamp with time zone,
	"api_version" text,
	"payload_enc" text,
	"status" text DEFAULT 'received' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_inbox_store_id_webhook_id_key" UNIQUE("store_id","webhook_id"),
	CONSTRAINT "webhook_inbox_status_check" CHECK (status IN ('received', 'done', 'skipped', 'failed', 'dead')),
	CONSTRAINT "webhook_inbox_attempts_check" CHECK (attempts >= 0),
	CONSTRAINT "webhook_inbox_ended_has_time" CHECK ((status IN ('done', 'skipped', 'dead')) = (processed_at IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "webhook_inbox" ADD CONSTRAINT "webhook_inbox_store_fk" FOREIGN KEY ("store_id","client_id","org_id") REFERENCES "public"."stores"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webhook_inbox_to_purge_idx" ON "webhook_inbox" USING btree ("id") WHERE payload_enc IS NOT NULL;--> statement-breakpoint
-- Never a client user's business, also not as ciphertext, like `store_connections`. The function
-- sits in a SELECT so it runs once per statement.
ALTER TABLE webhook_inbox ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY webhook_inbox_app ON webhook_inbox FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id)
         AND NOT (SELECT app.viewer_is_client()))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id)
              AND NOT (SELECT app.viewer_is_client()));--> statement-breakpoint
-- What a message said and whose it is never changes. No DELETE and no TRUNCATE.
GRANT SELECT, INSERT, UPDATE (status, attempts, last_error_code, processed_at, payload_enc)
  ON webhook_inbox TO pns_app;--> statement-breakpoint
-- 2. How far a store was read, when it was last asked, and when its subscriptions were compared.
ALTER TABLE "store_connections" ADD COLUMN "synced_through" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "store_connections" ADD COLUMN "last_poll_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "store_connections" ADD COLUMN "webhooks_checked_at" timestamp with time zone;--> statement-breakpoint
GRANT UPDATE (synced_through, last_poll_at, webhooks_checked_at) ON store_connections TO pns_app;--> statement-breakpoint
-- 3. The store's own time of change of an order. Empty on every order that is there: older.
ALTER TABLE "orders" ADD COLUMN "channel_updated_at" timestamp with time zone;--> statement-breakpoint
-- 4. A recheck caused by the store's hold.
ALTER TABLE "order_events" DROP CONSTRAINT "order_events_cause_check";--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_cause_check" CHECK (cause IN ('imported', 'edited', 'sku_mapping', 'payment', 'client_change', 'store_change'));--> statement-breakpoint
-- 5. Three functions that read past row level security (Q1 of the wave 7 plan, accepted by Ayaz on
-- 30 Dec 2026, ADR 0006).
-- 5a. The store behind a shop domain, for the public route: it must check a signature before it
-- has a scope. At most one row, by the exact domain, which a store never changes. The secret is
-- ciphertext, and only the app holds the key.
CREATE FUNCTION app.webhook_store(p_shop_domain text)
  RETURNS TABLE (store_id uuid, org_id uuid, client_id uuid, status text, app_secret_enc text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT s.id, s.org_id, s.client_id, s.status, c.app_secret_enc
    FROM public.stores s
    JOIN public.store_connections c ON c.store_id = s.id
   WHERE s.channel = 'shopify' AND s.shop_domain OPERATOR(public.=) p_shop_domain::public.citext
   LIMIT 1
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.webhook_store(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.webhook_store(text) TO pns_app;--> statement-breakpoint
-- 5b. The stores to ask for changes, over every org, after the given store: ids only. Run by the
-- poll as pns_relay, and never by the app login (like app.store_tokens_to_renew).
CREATE FUNCTION app.stores_to_poll(p_after_store_id uuid, p_limit integer)
  RETURNS TABLE (org_id uuid, client_id uuid, store_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT c.org_id, c.client_id, c.store_id
    FROM public.store_connections c
    JOIN public.stores s ON s.id = c.store_id
    JOIN public.clients k ON k.id = c.client_id
   WHERE c.access_token_enc IS NOT NULL AND s.status = 'active' AND k.status <> 'archived'
     AND (p_after_store_id IS NULL OR c.store_id > p_after_store_id)
   ORDER BY c.store_id LIMIT least(coalesce(p_limit, 100), 1000)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.stores_to_poll(uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.stores_to_poll(uuid, integer) TO pns_relay;--> statement-breakpoint
-- 5c. The messages received before a time whose payload is still there, the same way.
CREATE FUNCTION app.webhooks_to_purge(p_before timestamptz, p_after_id uuid, p_limit integer)
  RETURNS TABLE (org_id uuid, client_id uuid, webhook_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT w.org_id, w.client_id, w.id
    FROM public.webhook_inbox w
   WHERE w.payload_enc IS NOT NULL AND w.received_at < p_before
     AND (p_after_id IS NULL OR w.id > p_after_id)
   ORDER BY w.id LIMIT least(coalesce(p_limit, 100), 1000)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.webhooks_to_purge(timestamptz, uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.webhooks_to_purge(timestamptz, uuid, integer) TO pns_relay;--> statement-breakpoint
-- 6. Later migrations of the same batch wait for their locks as long as they did before.
SET LOCAL lock_timeout TO DEFAULT;
