-- ADR 0005 / spec 0009 part B: Better Auth's tables on their own login. Hand written;
-- reviewed by a human (CLAUDE.md rule 13). Forward only.
--
-- After this migration:
-- - pns_auth (Better Auth, the session guard, lockouts, rate limits, the auth sweep
--   and the auth CLIs) reaches the seven auth tables and nothing else;
-- - pns_app (every tenant transaction) reaches no auth table at all;
-- - the few auth writes that must commit with tenant rows go through four narrow
--   SECURITY DEFINER functions owned by pns_auth_fn (no login), executable by
--   pns_app only. Each checks its own preconditions and raises SQLSTATE PA001.
--
-- Runs as the owner, which on Render is not a superuser (AC-18): it creates the
-- roles (CREATEROLE), may SET ROLE to pns_auth_fn through a SET-only membership, and
-- lends pns_auth_fn CREATE on schema app only while it hands the functions over.
-- Passwords and LOGIN are set by `pnpm db:roles`, never here.

-- 1. Roles. Cluster wide, so create them only if missing (and tolerate a parallel
-- migration creating them first), as migration 0001 does.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['pns_auth', 'pns_auth_fn'] LOOP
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

-- 2. pns_app loses the auth schema. Every privilege, on the schema and its tables.
REVOKE ALL ON ALL TABLES IN SCHEMA auth FROM pns_app;
REVOKE ALL ON SCHEMA auth FROM pns_app;

-- 3. pns_auth: the seven auth tables, nothing else. No DELETE on auth.user
-- (migration 0004: nothing deletes auth users; cascades run from the child tables).
GRANT USAGE ON SCHEMA auth TO pns_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  auth.account, auth.session, auth.verification, auth.two_factor, auth.rate_limit,
  auth.sign_in_lockouts
  TO pns_auth;
GRANT SELECT, INSERT, UPDATE ON auth."user" TO pns_auth;

-- 4. pns_auth_fn: only what the four functions need.
GRANT USAGE ON SCHEMA auth, app TO pns_auth_fn;
GRANT EXECUTE ON FUNCTION app.org_id(), app.all_clients() TO pns_auth_fn;
GRANT SELECT, INSERT, UPDATE ON auth."user" TO pns_auth_fn;
GRANT SELECT, INSERT, DELETE ON auth.account TO pns_auth_fn;
GRANT SELECT, DELETE ON auth.two_factor, auth.session TO pns_auth_fn;
GRANT SELECT (id, org_id, email, name, status) ON public.users TO pns_auth_fn;
GRANT SELECT (id, org_id, user_id, accepted_at, revoked_at, expires_at) ON public.invites TO pns_auth_fn;

-- The functions read our tables inside the caller's org only.
CREATE POLICY users_auth_fn_select ON public.users FOR SELECT TO pns_auth_fn
  USING (org_id = app.org_id());
CREATE POLICY invites_auth_fn_select ON public.invites FOR SELECT TO pns_auth_fn
  USING (org_id = app.org_id());

-- 5. The four functions. Each takes ids only, copies values from our own tables,
-- names every object with its schema, and refuses with PA001 and a fixed message
-- that names the function only (no id, no email). A raise rolls back the caller's
-- statement, so nothing is written.

-- Invite create, new person: the auth user mirrors the invited users row.
CREATE FUNCTION app.auth_create_invited_user(user_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  u record;
BEGIN
  SELECT pu.id, pu.org_id, pu.email, pu.name INTO u
    FROM public.users pu
   WHERE pu.id = auth_create_invited_user.user_id
     AND pu.org_id = app.org_id()
     AND pu.status = 'invited';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'PA001', MESSAGE = 'app.auth_create_invited_user refused';
  END IF;
  -- A duplicate email surfaces as the normal unique violation (23505).
  INSERT INTO auth."user" (id, org_id, email, name, email_verified)
  VALUES (u.id, u.org_id, u.email, u.name, false);
END
$$;

-- Invite create, repeat invite: the auth user's name follows the users row.
CREATE FUNCTION app.auth_set_invited_name(user_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  u record;
BEGIN
  SELECT pu.id, pu.name INTO u
    FROM public.users pu
   WHERE pu.id = auth_set_invited_name.user_id
     AND pu.org_id = app.org_id()
     AND pu.status = 'invited';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'PA001', MESSAGE = 'app.auth_set_invited_name refused';
  END IF;
  UPDATE auth."user" au SET name = u.name, updated_at = pg_catalog.now() WHERE au.id = u.id;
END
$$;

-- Invite accept: the password credential for the invite's user. Returns whether
-- the user already has two factor on.
CREATE FUNCTION app.auth_set_credential(invite_id uuid, password_hash text) RETURNS boolean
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
     AND pu.status NOT IN ('disabled', 'archived');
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
$$;

-- Admin recovery: two factor, password and every session of one user of the org,
-- from an all clients scope only.
CREATE FUNCTION app.auth_reset_credentials(user_id uuid) RETURNS void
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
END
$$;

REVOKE ALL ON FUNCTION
  app.auth_create_invited_user(uuid), app.auth_set_invited_name(uuid),
  app.auth_set_credential(uuid, text), app.auth_reset_credentials(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.auth_create_invited_user(uuid), app.auth_set_invited_name(uuid),
  app.auth_set_credential(uuid, text), app.auth_reset_credentials(uuid)
  TO pns_app;

-- 6. Hand the functions to pns_auth_fn. On Postgres 16 a non superuser owner needs
-- to be able to SET ROLE to the new owner, which needs CREATE on the schema. The
-- membership is SET only (no INHERIT, so the owner never holds pns_auth_fn's
-- grants) and stays, so a later migration can change the functions; it lends
-- CREATE again for its own run. A superuser can already SET ROLE to anyone, so the
-- grant is skipped for it (and parallel test migrations never race on it).
DO $$
BEGIN
  IF NOT pg_has_role(current_user, 'pns_auth_fn', 'SET') THEN
    BEGIN
      EXECUTE format('GRANT pns_auth_fn TO %I WITH INHERIT FALSE, SET TRUE', current_user);
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END IF;
END
$$;
GRANT CREATE ON SCHEMA app TO pns_auth_fn;
ALTER FUNCTION app.auth_create_invited_user(uuid) OWNER TO pns_auth_fn;
ALTER FUNCTION app.auth_set_invited_name(uuid) OWNER TO pns_auth_fn;
ALTER FUNCTION app.auth_set_credential(uuid, text) OWNER TO pns_auth_fn;
ALTER FUNCTION app.auth_reset_credentials(uuid) OWNER TO pns_auth_fn;
REVOKE CREATE ON SCHEMA app FROM pns_auth_fn;
