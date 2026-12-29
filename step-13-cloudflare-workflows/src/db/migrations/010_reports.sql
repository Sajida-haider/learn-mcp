-- Durable year-end sales reports (step 13), locked by forced row-level security.
CREATE TABLE IF NOT EXISTS public.reports (
	org_id text NOT NULL,
	run_id text NOT NULL,
	user_id text NOT NULL,
	report_year integer NOT NULL CHECK (report_year BETWEEN 2000 AND 2100),
	status text NOT NULL DEFAULT 'running'
		CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'failed')),
	current_step text NOT NULL DEFAULT 'queued',
	summary_json jsonb,
	approved_by text,
	refusal_reason text,
	error_message text,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, run_id)
);

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.reports;
CREATE POLICY tenant_isolation ON public.reports FOR ALL TO PUBLIC
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.reports TO learn_mcp_step06_connector;
REVOKE TRUNCATE ON public.reports FROM PUBLIC, learn_mcp_step06_connector;
