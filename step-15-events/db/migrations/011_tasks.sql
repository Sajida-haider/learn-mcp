-- MCP Tasks metadata on public.reports (step 14).
ALTER TABLE public.reports
	ADD COLUMN IF NOT EXISTS months_requested integer NOT NULL DEFAULT 12,
	ADD COLUMN IF NOT EXISTS progress_pct integer NOT NULL DEFAULT 0,
	ADD COLUMN IF NOT EXISTS task_status text NOT NULL DEFAULT 'working',
	ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
