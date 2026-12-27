-- Spec 0020 (orders queue), slice 2: AC-16 and the indexes of AC-21. Drafted by drizzle-kit,
-- then ordered and completed by hand: the lock, the trigger, the grants and the policy. Forward
-- only (CLAUDE.md rule 13). It adds a table and indexes and changes no stored row.

-- 0. Every writer locks its order before its lines, so this takes `orders` first too (see
-- migration 0013). ACCESS EXCLUSIVE from the start, because DROP INDEX below needs it: taking
-- a weaker lock first and raising it later deadlocks with a session that has read an order and
-- is about to lock it. That holds when 0014 runs alone: in one batch with 0013, which takes the
-- weaker lock, the deadlock can still happen; then nothing is applied and the deploy runs again.
-- Reads of orders wait too, while this waits for its lock and while the indexes build (short at
-- today's few orders). It gives up after 10 seconds: then nothing is applied, the old
-- version keeps serving, and the deploy can run again.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE orders IN ACCESS EXCLUSIVE MODE;--> statement-breakpoint
-- 1. The queue. ORDER BY ... DESC asks for NULLS FIRST; the old index said NULLS LAST and could
-- not give the order. Read backwards, each one gives the oldest first.
DROP INDEX "orders_org_status_placed_idx";--> statement-breakpoint
CREATE INDEX "orders_org_status_placed_idx" ON "orders" USING btree ("org_id","status","placed_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "orders_org_placed_idx" ON "orders" USING btree ("org_id","placed_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "orders_client_placed_idx" ON "orders" USING btree ("org_id","client_id","placed_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "orders_store_placed_idx" ON "orders" USING btree ("store_id","placed_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "order_lines_sku_idx" ON "order_lines" USING btree ("sku_id","order_id") WHERE sku_id IS NOT NULL;--> statement-breakpoint
-- 2. Saved views: a person's own filters of a list. Never the words of a search.
CREATE TABLE "saved_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"surface" text NOT NULL,
	"name" text NOT NULL,
	"params" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saved_views_surface_check" CHECK (surface IN ('orders')),
	CONSTRAINT "saved_views_name_check" CHECK (char_length(name) BETWEEN 1 AND 40 AND name = btrim(name) AND name !~ '[[:cntrl:]]'),
	CONSTRAINT "saved_views_params_check" CHECK (jsonb_typeof(params) = 'object' AND octet_length(params::text) <= 2000)
);--> statement-breakpoint
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_user_fk" FOREIGN KEY ("user_id","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_views_user_surface_name_key" ON "saved_views" USING btree ("user_id","surface",lower(name));--> statement-breakpoint
CREATE TRIGGER saved_views_set_updated_at BEFORE UPDATE ON "saved_views" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- Its owner may also delete one: a preference, not a business record. Nothing for the relay.
GRANT SELECT, INSERT, UPDATE, DELETE ON saved_views TO pns_app;--> statement-breakpoint
ALTER TABLE saved_views ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- Only the transaction's own user, in its own org. With no user this equals nothing.
CREATE POLICY saved_views_app ON saved_views FOR ALL TO pns_app
  USING (org_id = app.org_id() AND user_id = app.user_id())
  WITH CHECK (org_id = app.org_id() AND user_id = app.user_id());--> statement-breakpoint
-- 3. Search by name. Row level security lets an index only answer with operators marked
-- leakproof, and the array operator is not, so as pns_app this search reads every order. This
-- runs as the owner, like app.author_side, and applies the rule of the `orders_app` policy
-- itself: change both together. Use its ids only to filter a read of `orders` under row level
-- security, never as the answer. It answers ids only, and nothing for an empty list. It relies on
-- `orders` NOT using FORCE ROW LEVEL SECURITY (rls.test.ts checks it).
CREATE FUNCTION app.orders_by_name_words(words text[]) RETURNS SETOF uuid
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT o.id FROM public.orders o
     WHERE cardinality(words) > 0 AND o.ship_to_name_bidx @> words
       AND o.org_id = app.org_id() AND app.client_visible(o.client_id)
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orders_by_name_words(text[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orders_by_name_words(text[]) TO pns_app;--> statement-breakpoint
-- 4. Later migrations of the same batch wait for their locks as long as they did before.
SET LOCAL lock_timeout TO DEFAULT;
