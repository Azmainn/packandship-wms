-- Spec 0015 (client and store management), AC-12: six rules on clients and stores. The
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
