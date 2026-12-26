-- Spec 0015 (client and store management), AC-12: six rules on clients and stores,
-- and the reading of invites after an archive (7). The
-- constraints are drafted by drizzle-kit, the rest is written by hand; forward only
-- (CLAUDE.md rule 13). It works with the API version before it. A Shopify store whose
-- domain breaks rule 5, or a manual store that holds a domain (rule 3), stops it and
-- nothing is applied: fix the row by hand first (deploy runbook, "Before the client and
-- store rules migration").

-- 1. Every client has its manual store, and that store is active. Archived clients too.
INSERT INTO stores (org_id, client_id, channel, name, status)
SELECT c.org_id, c.id, 'manual', 'Manual and CSV', 'active'
  FROM clients c
 WHERE NOT EXISTS (SELECT 1 FROM stores s WHERE s.client_id = c.id AND s.channel = 'manual');--> statement-breakpoint
UPDATE stores SET status = 'active', archived_at = NULL
 WHERE channel = 'manual' AND (status <> 'active' OR archived_at IS NOT NULL);--> statement-breakpoint

-- 2. The two archive marks agree. A row that has either one becomes archived by both.
UPDATE clients SET archived_at = now() WHERE status = 'archived' AND archived_at IS NULL;--> statement-breakpoint
UPDATE clients SET status = 'archived' WHERE archived_at IS NOT NULL AND status <> 'archived';--> statement-breakpoint
UPDATE stores SET archived_at = now() WHERE status = 'archived' AND archived_at IS NULL;--> statement-breakpoint
UPDATE stores SET status = 'archived' WHERE archived_at IS NOT NULL AND status <> 'archived';--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_archived_agree" CHECK ((status = 'archived') = (archived_at IS NOT NULL));--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_archived_agree" CHECK ((status = 'archived') = (archived_at IS NOT NULL));--> statement-breakpoint

-- 3. A manual store is always active and has no shop domain.
ALTER TABLE "stores" ADD CONSTRAINT "stores_manual_fixed" CHECK (channel <> 'manual' OR (status = 'active' AND shop_domain IS NULL));--> statement-breakpoint

-- 4. A return address is nothing or one JSON object.
ALTER TABLE "clients" ADD CONSTRAINT "clients_return_address_object" CHECK (return_address IS NULL OR jsonb_typeof(return_address) = 'object');--> statement-breakpoint

-- 5. A Shopify store's domain is lower case and Shopify's own. No rule for another channel.
-- The casts to text matter: on citext `=` and `~` ignore letter case.
UPDATE stores SET shop_domain = lower(shop_domain::text)
 WHERE channel = 'shopify' AND shop_domain::text <> lower(shop_domain::text);--> statement-breakpoint
ALTER TABLE "stores" ADD CONSTRAINT "stores_shop_domain_format" CHECK (channel <> 'shopify' OR shop_domain::text ~ '^[a-z0-9][a-z0-9-]*\.myshopify\.com$');--> statement-breakpoint

-- 6. The app login may update only these columns, so a store never changes client, channel
-- or shop domain. updated_at is set by the set_updated_at trigger, which needs no grant.
REVOKE UPDATE ON stores FROM pns_app;--> statement-breakpoint
GRANT UPDATE (name, status, last_synced_at, archived_at) ON stores TO pns_app;
--> statement-breakpoint

-- 7. An archived client leaves its users' scope (resolveScope). A person who holds two
-- clients then lost sight of every invite that names the archived one as well, while its
-- link still worked. True when at least one client in `ids` is in the scope and every other
-- one is among the caller's own user_scopes rows, so it shows nothing they could not see
-- before the archive, and nothing that belongs to the archived client alone. It reads
-- user_scopes as the caller: under row level security, their own org.
CREATE FUNCTION app.invite_clients_visible(ids uuid[]) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT app.clients_visible(ids)
        OR (EXISTS (SELECT 1 FROM unnest(ids) AS c(id) WHERE app.client_visible(c.id))
            AND NOT EXISTS (
                  SELECT 1 FROM unnest(ids) AS c(id)
                   WHERE NOT app.client_visible(c.id)
                     AND NOT EXISTS (SELECT 1 FROM public.user_scopes us
                                      WHERE us.user_id = app.user_id() AND us.client_id = c.id)))
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.invite_clients_visible(uuid[]) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.invite_clients_visible(uuid[]) TO pns_app;--> statement-breakpoint
-- Reading and revoking use it. A new invite still needs every client in the scope.
DROP POLICY invites_app ON invites;--> statement-breakpoint
CREATE POLICY invites_app_select ON invites FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.invite_clients_visible(client_ids));--> statement-breakpoint
CREATE POLICY invites_app_insert ON invites FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.clients_visible(client_ids)
              AND (app.all_clients() OR app.user_in_scope(user_id)));--> statement-breakpoint
CREATE POLICY invites_app_update ON invites FOR UPDATE TO pns_app
  USING (org_id = app.org_id() AND app.invite_clients_visible(client_ids))
  WITH CHECK (org_id = app.org_id() AND app.invite_clients_visible(client_ids)
              AND (app.all_clients() OR app.user_in_scope(user_id)));
