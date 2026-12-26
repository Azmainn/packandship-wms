-- Spec 0018 (order notes), slice 1: AC-2, AC-3 and AC-13. Drafted by drizzle-kit, then
-- ordered and completed by hand: grants, policies, the function that tells a client user and
-- the guard on holds and cancels. Forward only (CLAUDE.md rule 13). The table is new and no
-- existing row is changed: an old hold or cancel has no note and needs none.

-- 0. Every writer locks its order first and its history after it. Take them in the same order,
-- or this migration and a write in flight would wait for each other. EXCLUSIVE, because the
-- next weaker mode does not wait for a writer that has only locked its order (FOR UPDATE) so
-- far, and that one can deadlock too. Plain reads of orders go on.
LOCK TABLE orders IN EXCLUSIVE MODE;--> statement-breakpoint
-- 1. The target of a note's foreign key to its event. `id` is already unique, so this can
-- refuse no existing row.
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_id_order_id_key" UNIQUE("id","order_id");--> statement-breakpoint
-- 2. The notes.
CREATE TABLE "order_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"type" text NOT NULL,
	"body_enc" text,
	"visible_to_client" boolean NOT NULL,
	"author_kind" text NOT NULL,
	"author_user_id" uuid DEFAULT nullif(current_setting('app.user_id', true), '')::uuid,
	"order_event_id" uuid,
	"request_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_notes_type_check" CHECK (type IN ('internal', 'customer_issue', 'ok_to_dispatch', 'hold_reason', 'cancellation_request', 'cancellation')),
	CONSTRAINT "order_notes_has_text_or_event" CHECK (body_enc IS NOT NULL OR order_event_id IS NOT NULL),
	CONSTRAINT "order_notes_cancellation_has_text" CHECK (type <> 'cancellation' OR body_enc IS NOT NULL),
	CONSTRAINT "order_notes_internal_is_hidden" CHECK (type <> 'internal' OR NOT visible_to_client),
	CONSTRAINT "order_notes_cancellation_request_is_visible" CHECK (type <> 'cancellation_request' OR visible_to_client),
	CONSTRAINT "order_notes_client_note_is_visible" CHECK (author_kind <> 'client' OR visible_to_client),
	CONSTRAINT "order_notes_author_kind_check" CHECK (author_kind IN ('staff', 'client', 'system')),
	CONSTRAINT "order_notes_author_check" CHECK ((author_kind = 'system') = (author_user_id IS NULL)),
	CONSTRAINT "order_notes_command_type_has_event" CHECK (NOT (type IN ('hold_reason', 'cancellation_request', 'cancellation')) OR order_event_id IS NOT NULL),
	CONSTRAINT "order_notes_hand_type_has_no_event" CHECK (type NOT IN ('internal', 'customer_issue') OR order_event_id IS NULL),
	CONSTRAINT "order_notes_one_key_check" CHECK (request_key IS NULL OR order_event_id IS NULL)
);--> statement-breakpoint
ALTER TABLE "order_notes" ADD CONSTRAINT "order_notes_order_fk" FOREIGN KEY ("order_id","client_id","org_id") REFERENCES "public"."orders"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_notes" ADD CONSTRAINT "order_notes_author_fk" FOREIGN KEY ("author_user_id","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_notes" ADD CONSTRAINT "order_notes_event_fk" FOREIGN KEY ("order_event_id","order_id") REFERENCES "public"."order_events"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_notes_order_event_id_key" ON "order_notes" USING btree ("order_event_id") WHERE order_event_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "order_notes_order_id_request_key_key" ON "order_notes" USING btree ("order_id","request_key") WHERE request_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX "order_notes_order_idx" ON "order_notes" USING btree ("order_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "order_notes_order_visible_idx" ON "order_notes" USING btree ("order_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST) WHERE visible_to_client;--> statement-breakpoint
-- 3. False for a transaction with no user (a system job) and for a known staff or warehouse
-- user of its org; true for everyone else. It fails closed: a user it cannot find, or a role
-- added later and not listed here, reads as a client and sees less, never more. Runs as the
-- owner, like app.user_in_scope, so it relies on `users` NOT using FORCE ROW LEVEL SECURITY
-- (rls.test.ts checks it). The roles are the ones `roleKind` does not call client;
-- notes.test.ts compares the two for every role.
CREATE FUNCTION app.viewer_is_client() RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT app.user_id() IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.users u
       WHERE u.id = app.user_id() AND u.org_id = app.org_id()
         AND u.role IN ('admin', 'finance', 'supervisor', 'operator'))
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.viewer_is_client() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.viewer_is_client() TO pns_app;--> statement-breakpoint
-- 4. Append only for the app: no UPDATE, DELETE or TRUNCATE; nothing for the relay.
GRANT SELECT, INSERT ON order_notes TO pns_app;--> statement-breakpoint
ALTER TABLE order_notes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- A client user never reads a note that is not visible to the client. The function sits in a
-- SELECT so it runs once per statement, not once per row.
CREATE POLICY order_notes_app_select ON order_notes FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id)
         AND (visible_to_client OR NOT (SELECT app.viewer_is_client())));--> statement-breakpoint
-- The author and the author's side are the transaction's own: a caller can't forge them.
CREATE POLICY order_notes_app_insert ON order_notes FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id)
              AND author_user_id IS NOT DISTINCT FROM app.user_id()
              AND author_kind = CASE WHEN app.user_id() IS NULL THEN 'system'
                                     WHEN (SELECT app.viewer_is_client()) THEN 'client'
                                     ELSE 'staff' END);--> statement-breakpoint
-- 5. The guard: the app login cannot commit a hold or a cancel without its note, of the type
-- that `noteTypeForCommand` gives it, so a cancel always has its reason in words. The note's
-- foreign key needs the event, so the note is always of the same transaction. It runs when the
-- transaction commits. SECURITY INVOKER on purpose, like app.order_status_guard: as a definer
-- function current_user would be the owner and it would never fire. The caller can always read
-- the note it looks for: a client user's own note is visible by a check, and everyone else
-- reads all. The migrator is exempt (seed and test setup).
CREATE FUNCTION app.order_note_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER
  SET search_path = pg_catalog, pg_temp
  AS $$
BEGIN
  IF current_user = 'pns_app' AND NOT EXISTS (
    SELECT 1 FROM public.order_notes n
     WHERE n.order_event_id = NEW.id
       AND n.type = CASE WHEN NEW.command = 'cancel' THEN 'cancellation'
                         WHEN NEW.reason_code = 'cancellation_requested' THEN 'cancellation_request'
                         ELSE 'hold_reason' END
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'PO002',
      MESSAGE = 'a hold or a cancel needs its order_notes row in the same transaction';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.order_note_guard() FROM PUBLIC;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER order_events_note_guard
  AFTER INSERT ON order_events DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.command IN ('hold', 'cancel'))
  EXECUTE FUNCTION app.order_note_guard();
