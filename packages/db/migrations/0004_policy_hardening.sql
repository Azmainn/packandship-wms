-- Spec 0005 (roles and authorization policy): a client only scope can no longer write
-- staff users, warehouse scopes, other clients' scopes, org settings or warehouses.
-- Reads of users and user_scopes stay org wide (resolveScope reads the caller's own).

-- True when the transaction's scope covers every client of the org ('*').
CREATE FUNCTION app.all_clients() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT coalesce(current_setting('app.client_ids', true), '') = '*' $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.all_clients() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.all_clients() TO pns_app;--> statement-breakpoint

-- True when the target is a client user of this org whose existing scopes are all
-- inside the current scope's clients (a new user with no scopes counts). Runs as the
-- owner so it can read users and user_scopes without recursing into their policies.
-- This relies on users and user_scopes NOT using FORCE ROW LEVEL SECURITY (rls.test.ts
-- checks it). A client user with no scopes left counts as in scope: accepted in spec 0005.
CREATE FUNCTION app.user_in_scope(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT EXISTS (
             SELECT 1 FROM public.users u
              WHERE u.id = target AND u.org_id = app.org_id()
                AND u.role IN ('client_admin', 'client_viewer'))
       AND NOT EXISTS (
             SELECT 1 FROM public.user_scopes us
              WHERE us.user_id = target
                AND (us.client_id IS NULL OR NOT app.client_visible(us.client_id)))
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.user_in_scope(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.user_in_scope(uuid) TO pns_app;--> statement-breakpoint

DROP POLICY users_app ON users;--> statement-breakpoint
CREATE POLICY users_app_select ON users FOR SELECT TO pns_app
  USING (org_id = app.org_id());--> statement-breakpoint
CREATE POLICY users_app_insert ON users FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id()
              AND (app.all_clients() OR role IN ('client_admin', 'client_viewer')));--> statement-breakpoint
CREATE POLICY users_app_update ON users FOR UPDATE TO pns_app
  USING (org_id = app.org_id() AND (app.all_clients() OR app.user_in_scope(id)))
  WITH CHECK (org_id = app.org_id()
              AND (app.all_clients() OR role IN ('client_admin', 'client_viewer')));--> statement-breakpoint

DROP POLICY user_scopes_app ON user_scopes;--> statement-breakpoint
CREATE POLICY user_scopes_app_select ON user_scopes FOR SELECT TO pns_app
  USING (org_id = app.org_id());--> statement-breakpoint
CREATE POLICY user_scopes_app_insert ON user_scopes FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id()
              AND (app.all_clients()
                   OR (client_id IS NOT NULL AND app.client_visible(client_id)
                       AND app.user_in_scope(user_id))));--> statement-breakpoint
CREATE POLICY user_scopes_app_update ON user_scopes FOR UPDATE TO pns_app
  USING (org_id = app.org_id()
         AND (app.all_clients()
              OR (client_id IS NOT NULL AND app.client_visible(client_id)
                  AND app.user_in_scope(user_id))))
  WITH CHECK (org_id = app.org_id()
              AND (app.all_clients()
                   OR (client_id IS NOT NULL AND app.client_visible(client_id)
                       AND app.user_in_scope(user_id))));--> statement-breakpoint

DROP POLICY warehouses_app ON warehouses;--> statement-breakpoint
CREATE POLICY warehouses_app_select ON warehouses FOR SELECT TO pns_app
  USING (org_id = app.org_id());--> statement-breakpoint
CREATE POLICY warehouses_app_insert ON warehouses FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.all_clients());--> statement-breakpoint
CREATE POLICY warehouses_app_update ON warehouses FOR UPDATE TO pns_app
  USING (org_id = app.org_id() AND app.all_clients())
  WITH CHECK (org_id = app.org_id() AND app.all_clients());--> statement-breakpoint

DROP POLICY org_settings_app ON org_settings;--> statement-breakpoint
CREATE POLICY org_settings_app_select ON org_settings FOR SELECT TO pns_app
  USING (org_id = app.org_id());--> statement-breakpoint
CREATE POLICY org_settings_app_insert ON org_settings FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.all_clients());--> statement-breakpoint
CREATE POLICY org_settings_app_update ON org_settings FOR UPDATE TO pns_app
  USING (org_id = app.org_id() AND app.all_clients())
  WITH CHECK (org_id = app.org_id() AND app.all_clients());--> statement-breakpoint

-- Nothing deletes auth users: Better Auth's delete route is closed and cascades run
-- from the child tables (session, account, two_factor).
REVOKE DELETE ON auth."user" FROM pns_app;
