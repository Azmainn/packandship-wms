-- Spec 0021 (stock reservations), slice 1: AC-2 and AC-3. Drafted by drizzle-kit, then ordered
-- and completed by hand: the lock, the policies and grants, the guard and the two functions
-- that read across orgs. Forward only (CLAUDE.md rule 13). It adds one table, one key and three
-- functions, and changes no stored row.

-- 0. Every writer locks its order before its lines, so this takes `orders` first too, in the
-- mode and for the reasons of migration 0013. It gives up after 10 seconds: then nothing is
-- applied, the old version keeps serving, and the deploy can run again.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE orders IN EXCLUSIVE MODE;--> statement-breakpoint
-- 1. The target of a reservation's foreign key to its line. `id` is already unique, so this can
-- refuse no existing row. The waiting orders of a product are found through
-- `order_lines_sku_idx`, which migration 0014 made.
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_id_order_id_key" UNIQUE("id","order_id");--> statement-breakpoint
-- 2. The reservations.
CREATE TABLE "reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"release_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "reservations_qty_check" CHECK (qty BETWEEN 1 AND 100000),
	CONSTRAINT "reservations_status_check" CHECK (status IN ('active', 'released')),
	CONSTRAINT "reservations_release_reason_check" CHECK (release_reason IN ('order_cancelled', 'stock_short', 'order_changed')),
	CONSTRAINT "reservations_released_has_reason" CHECK ((status = 'released') = (release_reason IS NOT NULL)),
	CONSTRAINT "reservations_released_has_time" CHECK ((status = 'released') = (released_at IS NOT NULL))
);--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_order_fk" FOREIGN KEY ("order_id","client_id","org_id") REFERENCES "public"."orders"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_order_line_fk" FOREIGN KEY ("order_line_id","order_id") REFERENCES "public"."order_lines"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_sku_fk" FOREIGN KEY ("sku_id","client_id","org_id") REFERENCES "public"."skus"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reservations_one_active_per_line" ON "reservations" USING btree ("order_line_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "reservations_active_by_sku_idx" ON "reservations" USING btree ("sku_id","warehouse_id","qty") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "reservations_order_id_idx" ON "reservations" USING btree ("order_id");--> statement-breakpoint
ALTER TABLE reservations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY reservations_app_select ON reservations FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
CREATE POLICY reservations_app_insert ON reservations FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id) AND status = 'active');--> statement-breakpoint
-- Only an active row can be changed, and only to released: a release is final.
CREATE POLICY reservations_app_update ON reservations FOR UPDATE TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id) AND status = 'active')
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id) AND status = 'released');--> statement-breakpoint
-- No DELETE and no TRUNCATE, and nothing for the relay.
GRANT SELECT, INSERT, UPDATE (status, release_reason, released_at) ON reservations TO pns_app;--> statement-breakpoint
-- 3. The guard behind the one writer. It runs after the foreign keys of the row were checked.
-- PS003: the row must be for its line's product and quantity, in its order's warehouse. PS002:
-- the active rows of a product may not take more than its sellable units less its safety stock.
-- The product's lock makes two writers of one product run one after the other; the app's writer
-- holds it already. SECURITY DEFINER, so the sums see every row whatever the caller's scope is.
-- An update needs no check: it can only release. A correction of the stock may leave less than
-- was promised, on purpose (spec 0017); the job stock.settle-sku then takes units back.
CREATE FUNCTION app.reservation_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  held_back integer;
  reserved bigint;
  sellable bigint;
BEGIN
  SELECT k.safety_stock INTO held_back FROM public.skus k
   WHERE k.id = NEW.sku_id FOR NO KEY UPDATE;
  IF NOT EXISTS (
    SELECT 1 FROM public.order_lines l JOIN public.orders o ON o.id = l.order_id
     WHERE l.id = NEW.order_line_id AND l.order_id = NEW.order_id
       AND l.sku_id = NEW.sku_id AND l.quantity = NEW.qty AND o.warehouse_id = NEW.warehouse_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'PS003',
      MESSAGE = 'a reservation must match its order line and the warehouse of its order';
  END IF;
  SELECT coalesce(sum(r.qty), 0) INTO reserved FROM public.reservations r
   WHERE r.sku_id = NEW.sku_id AND r.warehouse_id = NEW.warehouse_id AND r.status = 'active';
  SELECT coalesce(sum(b.on_hand), 0) INTO sellable
    FROM public.stock_balances b JOIN public.locations l ON l.id = b.location_id
   WHERE b.sku_id = NEW.sku_id AND l.warehouse_id = NEW.warehouse_id AND l.type = 'sellable';
  IF reserved > sellable - held_back THEN
    RAISE EXCEPTION USING ERRCODE = 'PS002',
      MESSAGE = 'a reservation cannot take more than what is available';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.reservation_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER reservations_guard AFTER INSERT ON reservations
  FOR EACH ROW EXECUTE FUNCTION app.reservation_guard();--> statement-breakpoint
-- 4. Where reservations and orders disagree, over every org: ids only. Run by the nightly check
-- as pns_relay, and never by the app login, because it reads across orgs. Nothing younger than
-- `p_settled_for` counts, so an order that is being settled is left out.
--   order_without_stock   an early order says reserved, and its active rows do not match its lines
--   stock_without_order   an active row of a cancelled order, or of one that does not say reserved
--   reserved_above_shelf  a product holds more than its sellable units in that warehouse
CREATE FUNCTION app.stock_reservation_differences(p_settled_for interval DEFAULT '15 minutes')
  RETURNS TABLE (kind text, org_id uuid, client_id uuid, order_id uuid, sku_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT 'order_without_stock', o.org_id, o.client_id, o.id, NULL::uuid
    FROM public.orders o JOIN public.clients c ON c.id = o.client_id
   WHERE o.status IN ('NEW', 'AWAITING_STOCK', 'READY_TO_SHIP', 'ON_HOLD')
     AND o.stock_state = 'reserved' AND NOT c.shipping_only
     AND o.updated_at <= now() - p_settled_for
     AND EXISTS (
       SELECT 1 FROM public.order_lines l
        WHERE l.order_id = o.id AND NOT EXISTS (
          SELECT 1 FROM public.reservations r
           WHERE r.order_line_id = l.id AND r.status = 'active'
             AND r.sku_id = l.sku_id AND r.qty = l.quantity))
  UNION ALL
  SELECT 'stock_without_order', r.org_id, r.client_id, r.order_id, r.sku_id
    FROM public.reservations r JOIN public.orders o ON o.id = r.order_id
   WHERE r.status = 'active' AND (o.status = 'CANCELLED' OR o.stock_state <> 'reserved')
     AND o.updated_at <= now() - p_settled_for
  UNION ALL
  SELECT 'reserved_above_shelf', held.org_id, held.client_id, NULL::uuid, held.sku_id
    FROM (SELECT r.org_id, r.client_id, r.sku_id, r.warehouse_id, sum(r.qty) AS units
            FROM public.reservations r WHERE r.status = 'active'
           GROUP BY r.org_id, r.client_id, r.sku_id, r.warehouse_id) held
    LEFT JOIN LATERAL (
      SELECT sum(b.on_hand) AS units, max(b.updated_at) AS changed_at
        FROM public.stock_balances b JOIN public.locations l ON l.id = b.location_id
       WHERE b.sku_id = held.sku_id AND l.warehouse_id = held.warehouse_id AND l.type = 'sellable'
    ) shelf ON true
   WHERE held.units > coalesce(shelf.units, 0)
     AND coalesce(shelf.changed_at <= now() - p_settled_for, true)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.stock_reservation_differences(interval) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.stock_reservation_differences(interval) TO pns_relay;--> statement-breakpoint
-- 5. The orders a sweep settles, oldest first, over every org, after the given place in the list.
-- For pns_relay only, for the same reason. `stale` takes its orders from the function above, so
-- the sweep and the check can never mean different things.
CREATE FUNCTION app.orders_to_settle(
    p_kind text, p_after_placed_at timestamptz, p_after_id uuid, p_limit integer)
  RETURNS TABLE (org_id uuid, client_id uuid, order_id uuid, placed_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF p_kind = 'pending' THEN
    RETURN QUERY
      SELECT o.org_id, o.client_id, o.id, o.placed_at
        FROM public.orders o JOIN public.clients c ON c.id = o.client_id
       WHERE o.status = 'NEW' AND o.readiness_blockers = ARRAY['stock_pending']
         AND NOT c.shipping_only AND o.updated_at < now() - interval '2 minutes'
         AND (p_after_id IS NULL OR (o.placed_at, o.id) > (p_after_placed_at, p_after_id))
       ORDER BY o.placed_at, o.id LIMIT p_limit;
  ELSIF p_kind = 'awaiting' THEN
    RETURN QUERY
      SELECT o.org_id, o.client_id, o.id, o.placed_at FROM public.orders o
       WHERE o.status = 'AWAITING_STOCK'
         AND (p_after_id IS NULL OR (o.placed_at, o.id) > (p_after_placed_at, p_after_id))
       ORDER BY o.placed_at, o.id LIMIT p_limit;
  ELSIF p_kind = 'stale' THEN
    RETURN QUERY
      SELECT o.org_id, o.client_id, o.id, o.placed_at FROM public.orders o
       WHERE o.id IN (SELECT d.order_id FROM app.stock_reservation_differences() d
                       WHERE d.order_id IS NOT NULL)
         AND (p_after_id IS NULL OR (o.placed_at, o.id) > (p_after_placed_at, p_after_id))
       ORDER BY o.placed_at, o.id LIMIT p_limit;
  ELSE
    RAISE EXCEPTION 'unknown kind of orders to settle';
  END IF;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orders_to_settle(text, timestamptz, uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orders_to_settle(text, timestamptz, uuid, integer) TO pns_relay;--> statement-breakpoint
-- 6. Later migrations of the same batch wait for their locks as long as they did before.
SET LOCAL lock_timeout TO DEFAULT;
