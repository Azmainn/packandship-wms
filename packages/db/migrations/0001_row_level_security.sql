-- Spec 0003: tenancy and row level security. Hand written; reviewed by a human (CLAUDE.md rule 13).
--
-- Runs as the migrator, which owns every table. RLS is ENABLEd, not FORCEd, so the
-- owner (migrations, seed, db:roles) is not filtered. The app connects as pns_app,
-- which owns nothing and has no BYPASSRLS; the outbox relay connects as pns_relay.
-- Passwords and LOGIN are set by `pnpm db:roles`, never here.

-- 1. Roles. Roles belong to the cluster, not the database, so create them only if
-- missing (and tolerate a parallel migration creating them first).
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['pns_app', 'pns_relay'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      BEGIN
        EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT', r);
      EXCEPTION WHEN duplicate_object OR unique_violation THEN
        NULL;
      END;
    END IF;
  END LOOP;
END
$$;

-- Nobody but the owner creates objects in public.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO pns_app, pns_relay;

-- 2. Scope helpers. withScope writes these settings with set_config(..., true), so
-- they last one transaction. A missing or empty setting gives NULL / false, which
-- matches no row.
CREATE SCHEMA app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO pns_app, pns_relay;

CREATE FUNCTION app.org_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION app.user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- '*' = every client of the org; 'uuid,uuid' = those clients; '' or unset = none.
CREATE FUNCTION app.client_visible(client uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$
    SELECT CASE coalesce(current_setting('app.client_ids', true), '')
      WHEN '' THEN false
      WHEN '*' THEN true
      ELSE coalesce(client = ANY (string_to_array(current_setting('app.client_ids', true), ',')::uuid[]), false)
    END
  $$;

REVOKE ALL ON FUNCTION app.org_id(), app.user_id(), app.client_visible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_id(), app.user_id(), app.client_visible(uuid) TO pns_app, pns_relay;

-- 3. Grants for pns_app. No DELETE on business tables: rows are archived, never deleted.
GRANT SELECT ON organizations TO pns_app;
GRANT SELECT, INSERT, UPDATE ON
  warehouses, clients, users, user_scopes, stores, skus, orders, order_lines, org_settings, org_counters
  TO pns_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys TO pns_app;
GRANT SELECT, INSERT ON outbox, processed_events TO pns_app;

-- pns_relay: read the outbox and mark rows sent; nothing else in public.
GRANT SELECT, UPDATE (sent_at) ON outbox TO pns_relay;

-- 4. Row level security on every table.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE skus ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE processed_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY organizations_app ON organizations FOR SELECT TO pns_app
  USING (id = app.org_id());

-- Org level tables: the org's rows in every scope.
CREATE POLICY warehouses_app ON warehouses FOR ALL TO pns_app
  USING (org_id = app.org_id()) WITH CHECK (org_id = app.org_id());
CREATE POLICY users_app ON users FOR ALL TO pns_app
  USING (org_id = app.org_id()) WITH CHECK (org_id = app.org_id());
CREATE POLICY user_scopes_app ON user_scopes FOR ALL TO pns_app
  USING (org_id = app.org_id()) WITH CHECK (org_id = app.org_id());
CREATE POLICY org_settings_app ON org_settings FOR ALL TO pns_app
  USING (org_id = app.org_id()) WITH CHECK (org_id = app.org_id());
CREATE POLICY org_counters_app ON org_counters FOR ALL TO pns_app
  USING (org_id = app.org_id()) WITH CHECK (org_id = app.org_id());
CREATE POLICY processed_events_app ON processed_events FOR ALL TO pns_app
  USING (org_id = app.org_id()) WITH CHECK (org_id = app.org_id());

-- Client level tables: the org's rows of the clients in the scope.
CREATE POLICY clients_app ON clients FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(id));
CREATE POLICY stores_app ON stores FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));
CREATE POLICY skus_app ON skus FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));
CREATE POLICY orders_app ON orders FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));
CREATE POLICY order_lines_app ON order_lines FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));

-- Outbox: org events (no client) and events of the clients in the scope.
CREATE POLICY outbox_app ON outbox FOR ALL TO pns_app
  USING (org_id = app.org_id() AND (client_id IS NULL OR app.client_visible(client_id)))
  WITH CHECK (org_id = app.org_id() AND (client_id IS NULL OR app.client_visible(client_id)));

-- Idempotency keys: one policy per command. Permissive policies are OR'ed, so a
-- FOR ALL policy would let a live key be deleted.
CREATE POLICY idempotency_keys_app_select ON idempotency_keys FOR SELECT TO pns_app
  USING (org_id = app.org_id());
CREATE POLICY idempotency_keys_app_insert ON idempotency_keys FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id());
CREATE POLICY idempotency_keys_app_update ON idempotency_keys FOR UPDATE TO pns_app
  USING (org_id = app.org_id()) WITH CHECK (org_id = app.org_id());
CREATE POLICY idempotency_keys_app_delete ON idempotency_keys FOR DELETE TO pns_app
  USING (org_id = app.org_id() AND expires_at < now());

-- The relay reads every org's outbox and marks unsent rows sent.
CREATE POLICY outbox_relay_select ON outbox FOR SELECT TO pns_relay
  USING (true);
CREATE POLICY outbox_relay_update ON outbox FOR UPDATE TO pns_relay
  USING (sent_at IS NULL) WITH CHECK (true);

-- 5. Job queue (pg-boss). The migrator installs it and creates every queue
-- (`pnpm db:migrate`); the app and relay only use it. Default privileges cover the
-- tables pg-boss adds later (a partition per queue).
CREATE SCHEMA IF NOT EXISTS pgboss;
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
GRANT USAGE ON SCHEMA pgboss TO pns_app, pns_relay;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA pgboss TO pns_app, pns_relay;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA pgboss TO pns_app, pns_relay;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA pgboss TO pns_app, pns_relay;
ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO pns_app, pns_relay;
ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO pns_app, pns_relay;
ALTER DEFAULT PRIVILEGES IN SCHEMA pgboss
  GRANT EXECUTE ON FUNCTIONS TO pns_app, pns_relay;
