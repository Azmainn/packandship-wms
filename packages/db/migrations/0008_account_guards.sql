-- Security audit of 22 Dec 2026, S-6 and S-7 (docs/reviews/2026-12-22-security-app.md).
-- Hand written around the generated constraint; reviewed by a human (CLAUDE.md rule 13).
-- Forward only. Nothing here changes what the app does today: it makes the database
-- refuse what only a bug in the app could ask for.

-- 1. A recovery link names no clients and no warehouses.
ALTER TABLE "invites" ADD CONSTRAINT "invites_recovery_grants_nothing" CHECK (kind <> 'recovery' OR (cardinality(client_ids) = 0 AND cardinality(warehouse_ids) = 0));--> statement-breakpoint

-- 2. From a client scope an invite can only be written for a client user of that
-- scope. Before, only its clients were checked, so a wrong query could attach an
-- invite to an admin, and accepting it would have taken the account over.
DROP POLICY invites_app ON invites;--> statement-breakpoint
CREATE POLICY invites_app ON invites FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.clients_visible(client_ids))
  WITH CHECK (org_id = app.org_id() AND app.clients_visible(client_ids)
              AND (app.all_clients() OR app.user_in_scope(user_id)));--> statement-breakpoint

-- 3. The two functions below belong to pns_auth_fn, so they are replaced as that role
-- (migration 0006 let the owner switch to it) with CREATE lent for this run only.
GRANT SELECT (kind) ON public.invites TO pns_auth_fn;--> statement-breakpoint
GRANT SELECT (value), DELETE ON auth.verification TO pns_auth_fn;--> statement-breakpoint
GRANT CREATE ON SCHEMA app TO pns_auth_fn;--> statement-breakpoint
SET LOCAL ROLE pns_auth_fn;--> statement-breakpoint

-- Changed: which status each kind of link needs.
CREATE OR REPLACE FUNCTION app.auth_set_credential(invite_id uuid, password_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  target uuid;
  enabled boolean;
BEGIN
  SELECT i.user_id INTO target
    FROM public.invites i
    JOIN public.users pu ON pu.id = i.user_id AND pu.org_id = i.org_id
   WHERE i.id = auth_set_credential.invite_id
     AND i.org_id = app.org_id()
     AND i.accepted_at IS NULL
     AND i.revoked_at IS NULL
     AND i.expires_at > pg_catalog.now()
     -- An invite makes an account that isn't one yet; a recovery link restores one that is.
     AND pu.status = CASE i.kind WHEN 'invite' THEN 'invited' WHEN 'recovery' THEN 'active' END;
  IF NOT FOUND OR coalesce(auth_set_credential.password_hash, '') = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'PA001', MESSAGE = 'app.auth_set_credential refused';
  END IF;
  DELETE FROM auth.account a WHERE a.user_id = target AND a.provider_id = 'credential';
  INSERT INTO auth.account (user_id, account_id, provider_id, password)
  VALUES (target, target::text, 'credential', auth_set_credential.password_hash);
  UPDATE auth."user" au SET email_verified = true, updated_at = pg_catalog.now()
   WHERE au.id = target
  RETURNING au.two_factor_enabled INTO enabled;
  RETURN coalesce(enabled, false);
END
$$;--> statement-breakpoint

-- Changed: also ends reset links that were mailed before.
CREATE OR REPLACE FUNCTION app.auth_reset_credentials(user_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  target uuid;
BEGIN
  SELECT pu.id INTO target
    FROM public.users pu
   WHERE pu.id = auth_reset_credentials.user_id
     AND pu.org_id = app.org_id();
  IF NOT FOUND OR NOT app.all_clients() THEN
    RAISE EXCEPTION USING ERRCODE = 'PA001', MESSAGE = 'app.auth_reset_credentials refused';
  END IF;
  DELETE FROM auth.two_factor tf WHERE tf.user_id = target;
  DELETE FROM auth.account a WHERE a.user_id = target AND a.provider_id = 'credential';
  UPDATE auth."user" au SET two_factor_enabled = false, updated_at = pg_catalog.now()
   WHERE au.id = target;
  DELETE FROM auth.session se WHERE se.user_id = target;
  -- Mailed reset links and half done sign ins: their rows hold the user's id as the value.
  DELETE FROM auth.verification v WHERE v.value = target::text;
END
$$;--> statement-breakpoint

RESET ROLE;--> statement-breakpoint
REVOKE CREATE ON SCHEMA app FROM pns_auth_fn;--> statement-breakpoint

-- 4. Devices trusted by an older release (S-1): the app ignores them, now they are gone too.
DELETE FROM auth.verification WHERE identifier LIKE 'trust-device-%';
