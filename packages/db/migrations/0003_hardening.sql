CREATE UNIQUE INDEX "orders_org_own_number_key" ON "orders" USING btree ("org_id","number") WHERE source <> 'shopify';--> statement-breakpoint
-- The owner run lookup names its tables in full, so it needs nothing from public on
-- its search path; pg_temp last stops a temporary object shadowing pg_catalog.
ALTER FUNCTION app.open_invite(text) SET search_path = pg_catalog, pg_temp;
