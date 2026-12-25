-- Spec 0014 (product catalog), AC-10 and AC-11. Drafted by drizzle-kit, then ordered and
-- completed by hand; forward only (CLAUDE.md rule 13). A stored value that breaks a new
-- rule fails the migration and nothing is applied: fix it by hand first.

-- 1. A product's barcodes, client owned. A removed one keeps its row (removed_at), so the
-- unique rule holds among live rows only.
CREATE TABLE "sku_barcodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"sku_id" uuid NOT NULL,
	"barcode" text NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sku_barcodes_barcode_format_check" CHECK (char_length(barcode) BETWEEN 1 AND 255 AND barcode = btrim(barcode))
);
--> statement-breakpoint
ALTER TABLE "sku_barcodes" ADD CONSTRAINT "sku_barcodes_sku_fk" FOREIGN KEY ("sku_id","client_id","org_id") REFERENCES "public"."skus"("id","client_id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sku_barcodes_client_id_barcode_key" ON "sku_barcodes" USING btree ("client_id","barcode") WHERE removed_at IS NULL;--> statement-breakpoint
CREATE INDEX "sku_barcodes_sku_id_idx" ON "sku_barcodes" USING btree ("sku_id") WHERE removed_at IS NULL;--> statement-breakpoint
CREATE TRIGGER sku_barcodes_set_updated_at BEFORE UPDATE ON "sku_barcodes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
-- The same rule as skus. The app login takes a barcode off a product; it never edits or
-- deletes a row.
ALTER TABLE sku_barcodes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY sku_barcodes_app ON sku_barcodes FOR ALL TO pns_app
  USING (org_id = app.org_id() AND app.client_visible(client_id))
  WITH CHECK (org_id = app.org_id() AND app.client_visible(client_id));--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (removed_at) ON sku_barcodes TO pns_app;--> statement-breakpoint

-- 2. The new columns and rules of a product.
ALTER TABLE "skus" ADD COLUMN "handling_flags" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "reorder_level" integer;--> statement-breakpoint
ALTER TABLE "skus" ADD COLUMN "safety_stock" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_sku_format_check" CHECK (char_length(sku::text) BETWEEN 1 AND 255 AND sku::text = btrim(sku::text));--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_name_length_check" CHECK (char_length(name) BETWEEN 1 AND 200);--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_dimensions_together_check" CHECK (num_nonnulls(length_in, width_in, height_in) IN (0, 3));--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_handling_flags_check" CHECK (handling_flags <@ ARRAY['fragile', 'liquid', 'hazmat', 'own_box', 'adult_signature']::text[]);--> statement-breakpoint
ALTER TABLE "skus" ADD CONSTRAINT "skus_stock_levels_non_negative" CHECK (reorder_level >= 0 AND safety_stock >= 0);--> statement-breakpoint
-- One client's products, newest first. NULLS FIRST is what ORDER BY ... DESC asks for.
CREATE INDEX "skus_client_id_created_at_id_idx" ON "skus" USING btree ("client_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint

-- 3. Each stored barcode moves to its own row, then the column goes. No running code names
-- skus.barcode or selects every column of skus (AC-10).
INSERT INTO sku_barcodes (org_id, client_id, sku_id, barcode)
SELECT org_id, client_id, id, btrim(barcode) FROM skus WHERE btrim(barcode) <> '';--> statement-breakpoint
DROP INDEX "skus_client_id_barcode_key";--> statement-breakpoint
ALTER TABLE "skus" DROP COLUMN "barcode";--> statement-breakpoint

-- 4. The app login may update only these columns, so a product never changes client or org.
-- updated_at is set by the set_updated_at trigger, which needs no column grant.
REVOKE UPDATE ON skus FROM pns_app;--> statement-breakpoint
GRANT UPDATE (sku, name, image_url, weight_oz, length_in, width_in, height_in, handling_flags,
  reorder_level, safety_stock, status, archived_at) ON skus TO pns_app;
