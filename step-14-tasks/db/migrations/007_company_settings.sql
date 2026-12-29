-- Per-company settings and limits (step 7). One row per company, locked by the same
-- row-level security as every other business table.
CREATE TABLE IF NOT EXISTS public.company_settings (
	org_id text PRIMARY KEY,
	currency text NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
	fiscal_year_start_month smallint NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
	sales_threshold numeric(14, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
	updated_by text,
	updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_settings;
CREATE POLICY tenant_isolation ON public.company_settings FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON public.company_settings TO learn_mcp_step06_connector;
REVOKE TRUNCATE ON public.company_settings FROM PUBLIC, learn_mcp_step06_connector;
