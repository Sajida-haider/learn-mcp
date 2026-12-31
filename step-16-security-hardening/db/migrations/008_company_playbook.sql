-- Per-company playbook settings (step 10). One row per company, locked by the same
-- row-level security as every other business table.
CREATE TABLE IF NOT EXISTS public.company_playbook (
	org_id text PRIMARY KEY,
	sales_target text NOT NULL DEFAULT 'Grow monthly recurring revenue by 10% across core categories.',
	product_terms text NOT NULL DEFAULT 'Standard catalog pricing in company currency; no unapproved discounts.',
	sign_off_rules text NOT NULL DEFAULT 'Orders above the company sales threshold require manager sign-off.',
	updated_by text,
	updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_playbook;
CREATE POLICY tenant_isolation ON public.company_playbook FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON public.company_playbook TO learn_mcp_step06_connector;
REVOKE TRUNCATE ON public.company_playbook FROM PUBLIC, learn_mcp_step06_connector;
