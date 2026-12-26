-- Spec 0017 (stock ledger), AC-1 to AC-3 and AC-17. Drafted by drizzle-kit, then ordered
-- and completed by hand: grants, policies, the default locations, the trigger that applies a
-- movement to its balance, and the check of the ledger against the balances. Forward only
-- (CLAUDE.md rule 13). Every table is new; the only existing rows it reads are warehouses.

-- 1. Where stock lies. Readable in the whole org, like warehouses; the app login writes none.
CREATE TABLE "locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"code" "citext" NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "locations_warehouse_id_code_key" UNIQUE("warehouse_id","code"),
	CONSTRAINT "locations_id_org_id_key" UNIQUE("id","org_id"),
	CONSTRAINT "locations_code_format_check" CHECK (char_length(code::text) BETWEEN 1 AND 40 AND code::text = btrim(code::text)),
	CONSTRAINT "locations_name_length_check" CHECK (char_length(name) BETWEEN 1 AND 120),
	CONSTRAINT "locations_type_check" CHECK (type IN ('receiving', 'sellable', 'packing', 'quarantine', 'damaged', 'staging')),
	CONSTRAINT "locations_default_is_sellable" CHECK (NOT is_default OR type = 'sellable')
);--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locations" ADD CONSTRAINT "locations_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "locations_one_default_per_warehouse" ON "locations" USING btree ("warehouse_id") WHERE is_default;--> statement-breakpoint
CREATE TRIGGER locations_set_updated_at BEFORE UPDATE ON "locations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE locations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY locations_app_select ON locations FOR SELECT TO pns_app
  USING (org_id = app.org_id());--> statement-breakpoint
GRANT SELECT ON locations TO pns_app;--> statement-breakpoint
-- One default location for every warehouse there is. The seed makes it for a new one.
INSERT INTO locations (org_id, warehouse_id, code, name, type, is_default)
SELECT org_id, id, 'GENERAL', 'General stock', 'sellable', true FROM warehouses;--> statement-breakpoint
-- 2. The ledger. Append only for the app: no UPDATE, DELETE or TRUNCATE; nothing for the relay.
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"type" text NOT NULL,
	"from_location_id" uuid,
	"to_location_id" uuid,
	"qty" integer NOT NULL,
	"reason_code" text,
	"note" text,
	"scan_id" text NOT NULL,
	"line_no" integer DEFAULT 1 NOT NULL,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "stock_movements_scan_key" UNIQUE("org_id","scan_id","line_no"),
	CONSTRAINT "stock_movements_type_check" CHECK (type IN ('opening', 'adjustment')),
	CONSTRAINT "stock_movements_opening_sides_check" CHECK (type <> 'opening' OR (to_location_id IS NOT NULL AND from_location_id IS NULL)),
	CONSTRAINT "stock_movements_adjustment_sides_check" CHECK (type <> 'adjustment' OR num_nonnulls(from_location_id, to_location_id) = 1),
	CONSTRAINT "stock_movements_qty_check" CHECK (qty BETWEEN 1 AND 1000000),
	CONSTRAINT "stock_movements_reason_code_check" CHECK (reason_code IN ('entry_mistake', 'count_correction', 'received', 'damaged', 'lost', 'found', 'returned_to_client', 'other')),
	CONSTRAINT "stock_movements_adjustment_has_reason" CHECK ((type = 'adjustment') = (reason_code IS NOT NULL)),
	CONSTRAINT "stock_movements_reason_adds_check" CHECK (reason_code NOT IN ('received', 'found') OR to_location_id IS NOT NULL),
	CONSTRAINT "stock_movements_reason_removes_check" CHECK (reason_code NOT IN ('damaged', 'lost', 'returned_to_client') OR from_location_id IS NOT NULL),
	CONSTRAINT "stock_movements_note_length_check" CHECK (char_length(note) BETWEEN 1 AND 500),
	CONSTRAINT "stock_movements_other_has_note" CHECK (reason_code <> 'other' OR note IS NOT NULL),
	CONSTRAINT "stock_movements_scan_id_check" CHECK (char_length(scan_id) <= 200 AND scan_id ~ '^[a-z]+:.'),
	CONSTRAINT "stock_movements_line_no_check" CHECK (line_no >= 1)
);--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_sku_fk" FOREIGN KEY ("sku_id","client_id","org_id") REFERENCES "public"."skus"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_client_fk" FOREIGN KEY ("client_id","org_id") REFERENCES "public"."clients"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_from_location_fk" FOREIGN KEY ("from_location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_to_location_fk" FOREIGN KEY ("to_location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_actor_fk" FOREIGN KEY ("actor_user_id","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_one_opening_key" ON "stock_movements" USING btree ("sku_id","to_location_id") WHERE type = 'opening';--> statement-breakpoint
CREATE INDEX "stock_movements_sku_id_created_at_id_idx" ON "stock_movements" USING btree ("sku_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY stock_movements_app_select ON stock_movements FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
-- The actor is the scope's user (or none for a system job): a caller can't forge it.
CREATE POLICY stock_movements_app_insert ON stock_movements FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id)
              AND actor_user_id IS NOT DISTINCT FROM app.user_id());--> statement-breakpoint
GRANT SELECT, INSERT ON stock_movements TO pns_app;--> statement-breakpoint
-- 3. On hand per product and location. The app login only reads it: the trigger below is the
-- one writer.
CREATE TABLE "stock_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"on_hand" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_balances_sku_id_location_id_key" UNIQUE("sku_id","location_id"),
	CONSTRAINT "stock_balances_on_hand_check" CHECK (on_hand >= 0)
);--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_sku_fk" FOREIGN KEY ("sku_id","client_id","org_id") REFERENCES "public"."skus"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_location_fk" FOREIGN KEY ("location_id","org_id") REFERENCES "public"."locations"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_balances_location_id_idx" ON "stock_balances" USING btree ("location_id");--> statement-breakpoint
CREATE INDEX "stock_balances_client_on_hand_idx" ON "stock_balances" USING btree ("client_id") WHERE on_hand > 0;--> statement-breakpoint
CREATE TRIGGER stock_balances_set_updated_at BEFORE UPDATE ON "stock_balances" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE stock_balances ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY stock_balances_app_select ON stock_balances FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
GRANT SELECT ON stock_balances TO pns_app;--> statement-breakpoint
-- 4. Each movement changes its balance, in the same statement. SECURITY DEFINER because the
-- app login may not write a balance; the movement itself was checked by its policy, its checks
-- and its foreign keys. A balance that would go below zero fails its check, and the whole
-- transaction with it. Restoring movements and balances as data only with this trigger on would
-- count them twice: a full restore loads the data before the triggers.
CREATE FUNCTION app.apply_stock_movement() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF NEW.from_location_id IS NOT NULL THEN
    UPDATE public.stock_balances SET on_hand = on_hand - NEW.qty
     WHERE sku_id = NEW.sku_id AND location_id = NEW.from_location_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'PS001',
        MESSAGE = 'stock cannot leave a location that never held the product';
    END IF;
  END IF;
  IF NEW.to_location_id IS NOT NULL THEN
    INSERT INTO public.stock_balances AS b (org_id, client_id, sku_id, location_id, on_hand)
    VALUES (NEW.org_id, NEW.client_id, NEW.sku_id, NEW.to_location_id, NEW.qty)
    ON CONFLICT (sku_id, location_id) DO UPDATE SET on_hand = b.on_hand + NEW.qty;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.apply_stock_movement() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER stock_movements_apply AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.apply_stock_movement();--> statement-breakpoint
-- 5. Every balance that differs from the sum of its movements, over every org, a missing side
-- counting as zero. Ids and two numbers only. Run by the nightly check as pns_relay, and never
-- by the app login, because it reads across orgs.
CREATE FUNCTION app.stock_ledger_differences()
  RETURNS TABLE (org_id uuid, client_id uuid, sku_id uuid, location_id uuid, on_hand bigint, ledger bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  WITH sides AS (
    SELECT m.org_id, m.client_id, m.sku_id, m.to_location_id AS location_id, m.qty::bigint AS units
      FROM public.stock_movements m WHERE m.to_location_id IS NOT NULL
    UNION ALL
    SELECT m.org_id, m.client_id, m.sku_id, m.from_location_id, -m.qty::bigint
      FROM public.stock_movements m WHERE m.from_location_id IS NOT NULL
  ), summed AS (
    SELECT s.org_id, s.client_id, s.sku_id, s.location_id, sum(s.units)::bigint AS units
      FROM sides s GROUP BY s.org_id, s.client_id, s.sku_id, s.location_id
  )
  SELECT coalesce(b.org_id, l.org_id), coalesce(b.client_id, l.client_id),
         coalesce(b.sku_id, l.sku_id), coalesce(b.location_id, l.location_id),
         coalesce(b.on_hand, 0)::bigint, coalesce(l.units, 0)
    FROM summed l
    FULL JOIN public.stock_balances b
      ON b.org_id = l.org_id AND b.client_id = l.client_id
     AND b.sku_id = l.sku_id AND b.location_id = l.location_id
   WHERE coalesce(b.on_hand, 0) <> coalesce(l.units, 0)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.stock_ledger_differences() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.stock_ledger_differences() TO pns_relay;
