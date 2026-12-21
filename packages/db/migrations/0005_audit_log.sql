CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid,
	"actor_kind" text DEFAULT CASE WHEN nullif(current_setting('app.user_id', true), '') IS NULL THEN 'system' ELSE 'user' END NOT NULL,
	"actor_user_id" uuid DEFAULT nullif(current_setting('app.user_id', true), '')::uuid,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" uuid,
	"changed_fields" text[] DEFAULT '{}'::text[] NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_log_actor_kind_check" CHECK (actor_kind IN ('user', 'system')),
	CONSTRAINT "audit_log_actor_check" CHECK ((actor_kind = 'user') = (actor_user_id IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_client_fk" FOREIGN KEY ("client_id","org_id") REFERENCES "public"."clients"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_fk" FOREIGN KEY ("actor_user_id","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_org_time_idx" ON "audit_log" USING btree ("org_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audit_log_target_idx" ON "audit_log" USING btree ("org_id","target_type","target_id");--> statement-breakpoint
CREATE INDEX "audit_log_actor_idx" ON "audit_log" USING btree ("org_id","actor_user_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
-- Spec 0006: append only for the app. No UPDATE, DELETE or TRUNCATE; nothing for the relay.
GRANT SELECT, INSERT ON audit_log TO pns_app;--> statement-breakpoint
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- The actor is the scope's user (or none for a system job): a caller can't forge it.
CREATE POLICY audit_log_app_insert ON audit_log FOR INSERT TO pns_app
  WITH CHECK (org_id = app.org_id()
              AND (client_id IS NULL OR app.client_visible(client_id))
              AND actor_user_id IS NOT DISTINCT FROM app.user_id());--> statement-breakpoint
-- Read only from an all clients scope (admin; the endpoint also needs audit.read).
CREATE POLICY audit_log_app_select ON audit_log FOR SELECT TO pns_app
  USING (org_id = app.org_id() AND app.all_clients());
