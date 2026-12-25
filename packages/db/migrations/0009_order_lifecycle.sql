-- Spec 0013 (order lifecycle), slice 1: AC-9 and AC-12. Generated from the schema, with
-- the parts Drizzle cannot express written by hand: existing rows, grants, policies, the
-- event backfill and the status guard. Forward only; reviewed by a human (CLAUDE.md rule 13).

CREATE TABLE "order_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"order_version" integer NOT NULL,
	"command" text NOT NULL,
	"cause" text,
	"from_status" text,
	"to_status" text NOT NULL,
	"reason_code" text,
	"blockers" text[] DEFAULT '{}'::text[] NOT NULL,
	"actor_kind" text DEFAULT CASE WHEN nullif(current_setting('app.user_id', true), '') IS NULL THEN 'system' ELSE 'user' END NOT NULL,
	"actor_user_id" uuid DEFAULT nullif(current_setting('app.user_id', true), '')::uuid,
	"request_key" text,
	"xact_id" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_events_order_id_order_version_key" UNIQUE("order_id","order_version"),
	CONSTRAINT "order_events_order_version_check" CHECK (order_version >= 1),
	CONSTRAINT "order_events_command_check" CHECK (command IN ('import', 'recheck', 'stock_reserved', 'stock_short', 'hold', 'release', 'cancel', 'claim', 'label_purchased', 'label_voided', 'delivered', 'rma_created')),
	CONSTRAINT "order_events_cause_check" CHECK (cause IN ('imported', 'edited', 'sku_mapping', 'payment', 'client_change')),
	CONSTRAINT "order_events_recheck_has_cause" CHECK ((command = 'recheck') = (cause IS NOT NULL)),
	CONSTRAINT "order_events_from_status_check" CHECK (from_status IN ('NEW', 'READY_TO_SHIP', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'ON_HOLD', 'AWAITING_STOCK', 'CANCELLED', 'PARTIALLY_SHIPPED', 'RETURN_IN_PROGRESS')),
	CONSTRAINT "order_events_import_has_no_from" CHECK ((command = 'import') = (from_status IS NULL)),
	CONSTRAINT "order_events_to_status_check" CHECK (to_status IN ('NEW', 'READY_TO_SHIP', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'ON_HOLD', 'AWAITING_STOCK', 'CANCELLED', 'PARTIALLY_SHIPPED', 'RETURN_IN_PROGRESS')),
	CONSTRAINT "order_events_reason_code_check" CHECK (reason_code IN ('address_problem', 'customer_request', 'cancellation_requested', 'payment_or_fraud_check', 'stock_problem', 'client_instruction', 'other')),
	CONSTRAINT "order_events_hold_has_reason" CHECK ((command = 'hold') = (reason_code IS NOT NULL)),
	CONSTRAINT "order_events_blockers_check" CHECK (blockers <@ ARRAY['unpaid', 'address_incomplete', 'sku_unmapped', 'client_inactive', 'stock_pending', 'stock_short']::text[]),
	CONSTRAINT "order_events_actor_kind_check" CHECK (actor_kind IN ('user', 'system')),
	CONSTRAINT "order_events_actor_check" CHECK ((actor_kind = 'user') = (actor_user_id IS NOT NULL))
);
--> statement-breakpoint
DROP INDEX "orders_org_own_number_key";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "hold_reason" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "held_by" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "stock_state" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "address_problems" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "readiness_blockers" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
-- Existing rows, before the new checks. Nothing in the app could create an order or move
-- it out of NEW yet, so only rows made by hand can need this. An address is encrypted and
-- SQL cannot check it, so it counts as incomplete ('not_checked') until someone edits it.
-- One statement, because every update sets updated_at and held_at reads the old value.
UPDATE orders SET
  address_problems = '{not_checked}',
  readiness_blockers = CASE WHEN status IN ('NEW', 'AWAITING_STOCK', 'READY_TO_SHIP')
                            THEN '{address_incomplete}'::text[] ELSE readiness_blockers END,
  hold_reason = CASE WHEN status = 'ON_HOLD' THEN 'other' END,
  held_at = CASE WHEN status = 'ON_HOLD' THEN updated_at END,
  status = CASE WHEN status IN ('AWAITING_STOCK', 'READY_TO_SHIP') THEN 'NEW' ELSE status END;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_fk" FOREIGN KEY ("order_id","client_id","org_id") REFERENCES "public"."orders"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_actor_fk" FOREIGN KEY ("actor_user_id","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_events_order_id_request_key_key" ON "order_events" USING btree ("order_id","request_key") WHERE request_key IS NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_client_fk" FOREIGN KEY ("client_id","org_id") REFERENCES "public"."clients"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_held_by_fk" FOREIGN KEY ("held_by","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_open_by_client_idx" ON "orders" USING btree ("org_id","client_id","placed_at","id") WHERE status NOT IN ('SHIPPED', 'DELIVERED', 'CANCELLED');--> statement-breakpoint
CREATE UNIQUE INDEX "orders_org_own_number_key" ON "orders" USING btree ("org_id","number") WHERE source IN ('manual', 'csv');--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_hold_reason_check" CHECK (hold_reason IN ('address_problem', 'customer_request', 'cancellation_requested', 'payment_or_fraud_check', 'stock_problem', 'client_instruction', 'other'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_stock_state_check" CHECK (stock_state IN ('pending', 'reserved', 'short'));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_address_problems_check" CHECK (address_problems <@ ARRAY['name_missing', 'address1_missing', 'city_missing', 'region_missing', 'region_invalid', 'postal_code_missing', 'postal_code_invalid', 'country_not_us', 'not_checked']::text[]);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_readiness_blockers_check" CHECK (readiness_blockers <@ ARRAY['unpaid', 'address_incomplete', 'sku_unmapped', 'client_inactive', 'stock_pending', 'stock_short']::text[]);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_hold_has_reason" CHECK ((status = 'ON_HOLD') = (hold_reason IS NOT NULL));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_hold_has_time" CHECK ((hold_reason IS NULL) = (held_at IS NULL));--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_ready_has_no_blocker" CHECK (status <> 'READY_TO_SHIP' OR cardinality(readiness_blockers) = 0);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_awaiting_stock_is_short" CHECK (status <> 'AWAITING_STOCK' OR readiness_blockers = ARRAY['stock_short']::text[]);--> statement-breakpoint
-- Append only for the app: no UPDATE, DELETE or TRUNCATE; nothing for the relay.
GRANT SELECT, INSERT ON order_events TO pns_app;--> statement-breakpoint
ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY order_events_app_select ON order_events FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
-- The actor is the scope's user (or none for a system job): a caller can't forge it.
CREATE POLICY order_events_app_insert ON order_events FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id)
              AND actor_user_id IS NOT DISTINCT FROM app.user_id());--> statement-breakpoint
-- The history of every order starts with one import event, at the version it has now.
INSERT INTO order_events
  (org_id, client_id, order_id, order_version, command, to_status, blockers, actor_kind, actor_user_id)
SELECT org_id, client_id, id, order_version, 'import', status, readiness_blockers, 'system', NULL
  FROM orders;--> statement-breakpoint
-- The status guard: the app login cannot commit a new order or a changed status without an
-- order_events row written in the same transaction. It runs when the transaction commits,
-- so the order and its event may be written in either order. SECURITY INVOKER on purpose:
-- as a definer function current_user would be the owner and it would never fire. The
-- migrator is exempt, as it is from row level security (seed and test setup).
CREATE FUNCTION app.order_status_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF current_user = 'pns_app' AND NOT EXISTS (
    SELECT 1 FROM public.order_events e
     WHERE e.order_id = NEW.id
       AND e.to_status = NEW.status
       AND e.xact_id = pg_current_xact_id()
       AND (TG_OP = 'INSERT' OR e.from_status = OLD.status)
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'PO001',
      MESSAGE = 'an order status needs its order_events row in the same transaction';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.order_status_guard() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_status_guard_insert
  AFTER INSERT ON orders DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.order_status_guard();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_status_guard_update
  AFTER UPDATE OF status ON orders DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app.order_status_guard();
