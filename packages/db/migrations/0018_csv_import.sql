-- Spec 0025 (CSV order import), PR 1, with what PR 2 needs because it has no migration. Drafted
-- by drizzle-kit, then completed by hand: the lock, policies, grants and the list for the purge
-- job. Forward only (CLAUDE.md rule 13). It adds two tables and changes no row.

-- 0. A foreign key locks the table it points to against writes, so it takes `orders` first, as
-- every order writer does, and gives up after 10 seconds. Why: 0013.
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
LOCK TABLE orders IN SHARE ROW EXCLUSIVE MODE;--> statement-breakpoint
-- 1. The tables, checks and indexes, as drizzle-kit wrote them.
CREATE TABLE "import_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"row_count" integer NOT NULL,
	"header" jsonb NOT NULL,
	"mapping" jsonb NOT NULL,
	"status" text DEFAULT 'previewed' NOT NULL,
	"ready_count" integer DEFAULT 0 NOT NULL,
	"waiting_count" integer DEFAULT 0 NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"error_count" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"purge_after" timestamp with time zone DEFAULT now() + interval '30 days' NOT NULL,
	"purged_at" timestamp with time zone,
	CONSTRAINT "import_jobs_id_client_id_org_id_key" UNIQUE("id","client_id","org_id"),
	CONSTRAINT "import_jobs_status_check" CHECK (status IN ('previewed', 'importing', 'done', 'failed')),
	CONSTRAINT "import_jobs_header_array" CHECK (jsonb_typeof(header) = 'array'),
	CONSTRAINT "import_jobs_mapping_object" CHECK (jsonb_typeof(mapping) = 'object'),
	CONSTRAINT "import_jobs_counts_check" CHECK (least(ready_count, waiting_count, duplicate_count, error_count) >= 0 AND ready_count + waiting_count + duplicate_count + error_count = row_count)
);
--> statement-breakpoint
CREATE TABLE "import_rows" (
	"job_id" uuid NOT NULL,
	"row_no" integer NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"order_ref" text,
	"cells_enc" text,
	"preview" text NOT NULL,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"reason_codes" text[] DEFAULT '{}'::text[] NOT NULL,
	"order_id" uuid,
	CONSTRAINT "import_rows_pkey" PRIMARY KEY("job_id","row_no"),
	CONSTRAINT "import_rows_preview_check" CHECK (preview IN ('ready', 'will_wait', 'already_imported', 'error')),
	CONSTRAINT "import_rows_outcome_check" CHECK (outcome IN ('pending', 'created', 'already_imported', 'error'))
);
--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_store_fk" FOREIGN KEY ("store_id","client_id","org_id") REFERENCES "public"."stores"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_created_by_fk" FOREIGN KEY ("created_by","org_id") REFERENCES "public"."users"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_job_fk" FOREIGN KEY ("job_id","client_id","org_id") REFERENCES "public"."import_jobs"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_order_fk" FOREIGN KEY ("order_id","client_id","org_id") REFERENCES "public"."orders"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_jobs_client_file_idx" ON "import_jobs" USING btree ("client_id","file_sha256");--> statement-breakpoint
CREATE INDEX "import_jobs_client_newest_idx" ON "import_jobs" USING btree ("client_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "import_jobs_to_purge_idx" ON "import_jobs" USING btree ("purge_after") WHERE purged_at IS NULL;--> statement-breakpoint
-- 2. Who sees what: every role that may import, inside its own clients.
ALTER TABLE import_jobs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY import_jobs_app ON import_jobs FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY import_rows_app ON import_rows FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
-- An import never moves to another org, client or store, and its hash is never another one. A
-- row is emptied, never deleted. No DELETE and no TRUNCATE. The file name, the header and
-- order_ref are plain text that may hold a customer's details: the purge empties them too.
GRANT SELECT, INSERT, UPDATE (file_name, header, mapping, status, ready_count, waiting_count,
  duplicate_count, error_count, error_code, started_at, finished_at, purged_at)
  ON import_jobs TO pns_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (order_ref, preview, outcome, reason_codes, order_id, cells_enc)
  ON import_rows TO pns_app;--> statement-breakpoint
-- 3. The imports whose rows are to be emptied before a time, over every org, after the given
-- import: ids only. Run by the daily purge job (PR 2) as pns_relay, and never by the app login,
-- because it reads across orgs (like app.store_tokens_to_renew).
CREATE FUNCTION app.imports_to_purge(p_before timestamptz, p_after_id uuid, p_limit integer)
  RETURNS TABLE (org_id uuid, client_id uuid, job_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  SELECT j.org_id, j.client_id, j.id
    FROM public.import_jobs j
   WHERE j.purged_at IS NULL AND j.purge_after < p_before
     AND (p_after_id IS NULL OR j.id > p_after_id)
   ORDER BY j.id LIMIT least(coalesce(p_limit, 100), 1000)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app.imports_to_purge(timestamptz, uuid, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.imports_to_purge(timestamptz, uuid, integer) TO pns_relay;--> statement-breakpoint
-- 4. Later migrations of the same batch wait for their locks as long as they did before.
SET LOCAL lock_timeout TO DEFAULT;
