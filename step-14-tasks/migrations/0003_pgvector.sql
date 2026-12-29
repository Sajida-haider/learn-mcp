-- +migrate Up
CREATE EXTENSION IF NOT EXISTS vector;

-- policy_documents stores one row per document (e.g. a policy PDF or knowledge base article)
create table if not exists "policy_documents" (
	"id" text not null primary key,
	"org_id" text not null references "organization" ("id") on delete cascade,
	"document_id" text not null, -- e.g. "discount-policy", "returns-policy"
	"line" integer not null, -- the line/paragraph number within the document
	"content" text not null, -- the policy text snippet
	"embedding vector(1024)" not null,
	"created_at" text not null default (datetime('now'))
);

-- policy_passages stores one short passage per rule within each document
create table if not exists "policy_passages" (
	"id" text not null primary key,
	"org_id" text not null references "organization" ("id") on delete cascade,
	"document_id" text not null,
	"line" integer not null,
	"content" text not null, -- one rule's text snippet
	"embedding vector(1024)" not null,
	"created_at" text not null default (datetime('now'))
);

-- Add description and embedding to products table (one sentence description + vector)
alter table if not exists "products"
	add column if not exists "description" text,
	add column if not exists "description_embedding" vector(1024);

-- Row-level security: only the company's own rows are visible
create policy if not exists "policy_documents_org_select" on "policy_documents"
	for select using (org_id = current_setting('app.tenant_org_id')::text);

create policy if not exists "policy_documents_org_insert" on "policy_documents"
	for insert with check (org_id = current_setting('app.tenant_org_id')::text);

create policy if not exists "policy_documents_org_update" on "policy_documents"
	for update using (org_id = current_setting('app.tenant_org_id')::text);

create policy if not exists "policy_passages_org_select" on "policy_passages"
	for select using (org_id = current_setting('app.tenant_org_id')::text);

create policy if not exists "policy_passages_org_insert" on "policy_passages"
	for insert with check (org_id = current_setting('app.tenant_org_id')::text);

create policy if not exists "policy_passages_org_update" on "policy_passages"
	for update using (org_id = current_setting('app.tenant_org_id')::text);

-- Products RLS stays the same as before (shared schema, tenant org_id)