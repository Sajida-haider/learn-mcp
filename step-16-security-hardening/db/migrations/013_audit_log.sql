-- Structured audit log for MCP tool calls and background jobs (step 16).
CREATE TABLE IF NOT EXISTS public.audit_logs (
	org_id text NOT NULL,
	audit_id text NOT NULL,
	user_id text NOT NULL,
	actor_type text NOT NULL DEFAULT 'user',
	tool_name text NOT NULL,
	outcome text NOT NULL,
	duration_ms integer NOT NULL DEFAULT 0,
	created_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, audit_id)
);

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.audit_logs;
CREATE POLICY tenant_isolation ON public.audit_logs
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON public.audit_logs TO learn_mcp_step06_connector;
