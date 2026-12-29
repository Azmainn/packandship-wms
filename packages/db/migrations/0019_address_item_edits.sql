-- Spec 0028 (address and item edits). Drafted by drizzle-kit, then ordered and completed by
-- hand: the lock and the two function bodies. Forward only (CLAUDE.md rule 13). It adds two
-- columns, narrows two indexes, gives two functions a new body, and changes no stored row.

-- 0. Every writer locks its order before its lines and events, so this takes `orders` first too,
-- as migration 0016 does. It gives up after 10 seconds: then nothing is applied, the old version
-- keeps serving, and the deploy can run again.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE orders IN EXCLUSIVE MODE;--> statement-breakpoint
-- 1. A line that an edit took off its order stays, marked. Its source line id is free again, and
-- the index of a product's orders holds live lines only.
ALTER TABLE "order_lines" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
DROP INDEX "order_lines_order_id_source_line_id_key";--> statement-breakpoint
DROP INDEX "order_lines_sku_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "order_lines_order_id_source_line_id_key" ON "order_lines" USING btree ("order_id","source_line_id") WHERE source_line_id IS NOT NULL AND removed_at IS NULL;--> statement-breakpoint
CREATE INDEX "order_lines_sku_idx" ON "order_lines" USING btree ("sku_id","order_id") WHERE sku_id IS NOT NULL AND removed_at IS NULL;--> statement-breakpoint
-- 2. What an edit changed, on its event. Every event that is there gets the empty list.
ALTER TABLE "order_events" ADD COLUMN "changed_parts" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_changed_parts_check" CHECK (changed_parts <@ ARRAY['address', 'lines']::text[]);--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_changed_parts_only_edited" CHECK (cardinality(changed_parts) = 0 OR cause IS NOT DISTINCT FROM 'edited');--> statement-breakpoint
-- 3. ISOLATED, WAITS FOR AYAZ (Q1 of docs/reviews/2026-12-29-wave-6-plan.md, edit E3). The two
-- functions of migration 0016 that read `order_lines` learn that a removed line is none. Each is
-- the body of 0016 with one more condition, `l.removed_at IS NULL`; 3a has a second one, which
-- its own note names. Nothing else differs. CREATE OR REPLACE keeps the owner and the grants; the
-- name, the arguments, SECURITY DEFINER and the `search_path` are written as they were.
-- 3a. Needed (AC-4): without it the nightly check reports every order with a removed line as
-- `order_without_stock`, and the sweep settles it again and again. Second condition: a removed
-- line that still holds stock is reported as `stock_without_order`. No other part would see it,
-- and nothing of ours makes one.
CREATE OR REPLACE FUNCTION app.stock_reservation_differences(p_settled_for interval DEFAULT '15 minutes')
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
        WHERE l.order_id = o.id AND l.removed_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM public.reservations r
           WHERE r.order_line_id = l.id AND r.status = 'active'
             AND r.sku_id = l.sku_id AND r.qty = l.quantity))
  UNION ALL
  SELECT 'stock_without_order', r.org_id, r.client_id, r.order_id, r.sku_id
    FROM public.reservations r JOIN public.orders o ON o.id = r.order_id
   WHERE r.status = 'active' AND (o.status = 'CANCELLED' OR o.stock_state <> 'reserved'
           OR EXISTS (SELECT 1 FROM public.order_lines l
                       WHERE l.id = r.order_line_id AND l.removed_at IS NOT NULL))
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
-- 3b. A guard for the invariant that a removed line holds no stock: a reservation for one is
-- refused with PS003. This one may be dropped without breaking 3a.
CREATE OR REPLACE FUNCTION app.reservation_guard() RETURNS trigger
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
       AND l.removed_at IS NULL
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
-- 4. Later migrations of the same batch wait for their locks as long as they did before.
SET LOCAL lock_timeout TO DEFAULT;
