-- Background CSV order imports (step 12), locked by forced row-level security.
CREATE TABLE IF NOT EXISTS public.imports (
	org_id text NOT NULL,
	import_id text NOT NULL,
	user_id text NOT NULL,
	status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'completed', 'refused')),
	total_rows integer NOT NULL CHECK (total_rows >= 0),
	rows_done integer NOT NULL DEFAULT 0 CHECK (rows_done >= 0),
	rows_failed integer NOT NULL DEFAULT 0 CHECK (rows_failed >= 0),
	refusal_reason text,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, import_id)
);

CREATE TABLE IF NOT EXISTS public.import_errors (
	org_id text NOT NULL,
	import_id text NOT NULL,
	row_number integer NOT NULL CHECK (row_number > 0),
	reason text NOT NULL,
	PRIMARY KEY (org_id, import_id, row_number),
	FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id) ON DELETE CASCADE
);

-- Tracks each imported CSV row by (org_id, import_id, row_number) so at-least-once
-- queue redelivery never creates duplicate orders.
CREATE TABLE IF NOT EXISTS public.imported_order_rows (
	org_id text NOT NULL,
	import_id text NOT NULL,
	row_number integer NOT NULL CHECK (row_number > 0),
	order_id integer NOT NULL,
	PRIMARY KEY (org_id, import_id, row_number),
	FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id) ON DELETE CASCADE
);

DO $rls$
DECLARE
	t text;
BEGIN
	FOREACH t IN ARRAY ARRAY[
		'public.imports',
		'public.import_errors',
		'public.imported_order_rows'
	] LOOP
		EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
		EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
		EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', t);
		EXECUTE format(
			'CREATE POLICY tenant_isolation ON %s FOR ALL TO PUBLIC '
			'USING (org_id = current_setting(''app.tenant_id'', true)) '
			'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
			t
		);
		EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %s TO learn_mcp_step06_connector', t);
		EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, learn_mcp_step06_connector', t);
	END LOOP;
END
$rls$;
