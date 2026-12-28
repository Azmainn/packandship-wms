-- Spec 0024 (user management): changing a person's clients or warehouses takes rows away,
-- and the app login could only add and change them. Only a scope that covers every client of
-- the org may delete, so a client admin still can't. Hand written, forward only.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
GRANT DELETE ON user_scopes TO pns_app;--> statement-breakpoint
CREATE POLICY user_scopes_app_delete ON user_scopes FOR DELETE TO pns_app
  USING (org_id = app.org_id() AND app.all_clients());--> statement-breakpoint
SET LOCAL lock_timeout TO DEFAULT;
