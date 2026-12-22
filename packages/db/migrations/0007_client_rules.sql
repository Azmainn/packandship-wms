-- Spec 0009 (tenant isolation thread), Part A: three client rules in the database
-- (AC-7). Hand written, forward only (CLAUDE.md rule 13).

-- 1. Codes are stored in capitals and hold the AC-2 format. Only the ASCII letters
-- a to z are raised, as in @pns/domain: upper() would also turn `ı` into `I`, and so
-- could collide with a code that is already in capitals. ASCII letters cannot
-- collide, because the unique rule on (org_id, code) is blind to their case
-- (citext). A stored code that still breaks the format (length or characters)
-- fails the migration and nothing is applied: fix it by hand first (deploy
-- runbook, "Before migration 0007").
-- The cast to text matters: on citext `~` ignores letter case.
UPDATE clients
   SET code = translate(code::text, 'abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')
 WHERE code::text ~ '[a-z]';--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_code_format_check" CHECK (code::text ~ '^[A-Z0-9][A-Z0-9-]{0,10}[A-Z0-9]$');--> statement-breakpoint

-- 2. The app login may update only these columns, so code, org_id, id and created_at
-- are fixed for good. updated_at is set by the set_updated_at trigger, which needs no
-- column grant.
REVOKE UPDATE ON clients FROM pns_app;--> statement-breakpoint
GRANT UPDATE (warehouse_id, name, status, shipping_only, return_address, archived_at)
  ON clients TO pns_app;--> statement-breakpoint

-- 3. Split policies, as migration 0004 did for warehouses: reading stays "clients in
-- scope"; insert and update need a scope that covers every client of the org. Under
-- a client scope an insert fails (42501) and an update changes zero rows. No DELETE
-- grant, so no delete policy.
DROP POLICY clients_app ON clients;--> statement-breakpoint
CREATE POLICY clients_app_select ON clients FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(id));--> statement-breakpoint
CREATE POLICY clients_app_insert ON clients FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.all_clients());--> statement-breakpoint
CREATE POLICY clients_app_update ON clients FOR UPDATE TO pns_app
  USING (org_id = app.org_id() AND app.all_clients())
  WITH CHECK (org_id = app.org_id() AND app.all_clients());--> statement-breakpoint

DROP POLICY stores_app ON stores;--> statement-breakpoint
CREATE POLICY stores_app_select ON stores FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
CREATE POLICY stores_app_insert ON stores FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.all_clients());--> statement-breakpoint
CREATE POLICY stores_app_update ON stores FOR UPDATE TO pns_app
  USING (org_id = app.org_id() AND app.all_clients())
  WITH CHECK (org_id = app.org_id() AND app.all_clients());
