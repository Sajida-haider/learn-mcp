Live URL: https://learn-mcp-step-04.sajidahaider889.workers.dev/mcp

# Step 04 Notes — `learn-mcp-step-04`

Defence video: ADD YOUR VIDEO LINK HERE

## File Overview

- `package.json` — Configures `learn-mcp-step-04` scripts (`dev`, `build`, `deploy`, `check`, `format`, `test`, `typecheck`) and adds `better-auth`, `@better-auth/mcp` and `@better-auth/cimd` (all 1.7.30).
- `cloudflare.config.ts` — Names Worker `learn-mcp-step-04`, sets `compatibilityDate: "2026-12-14"`, and binds `NOTES` (Workers KV), `AUTH_DB` (D1), `BETTER_AUTH_SECRET` (secret) and `BETTER_AUTH_URL` (text).
- `migrations/0001_better_auth.sql` — Better Auth tables for users, sessions, companies, members and OAuth clients and tokens.
- `src/auth.ts` — Better Auth setup with the `jwt()`, `organization()`, `mcp()` and `cimd()` plugins.
- `src/cimd-fetch.ts` — Fetches Client ID Metadata Documents over HTTPS, refuses redirects and lets `304 Not Modified` through.
- `src/tenant.ts` — Creates the personal company and looks up membership and role in D1.
- `src/pages.ts` — Sign-in, choose-company and consent pages.
- `src/index.ts` — Protects `/mcp` with `requireMcpAuth` and routes the OAuth and discovery endpoints.
- `src/server.ts` — The notes tools, `list_company_members`, the `note://{id}` resource and the `summarize_notes` prompt.
- `src/notes-store.ts` — Workers KV storage, with every key scoped to company and user.
- `vite.config.ts` — Aliases `zod/v4` to `zod` so only one copy of Zod is bundled.
- `test/index.test.ts` — Tests sign-in, discovery, note isolation, the admin role check and the CIMD fetcher.

## How Sign-In Works

1. The client calls `/mcp` without a token and gets `401` with a `WWW-Authenticate` header pointing to the protected-resource metadata.
2. The client reads the metadata and finds the authorization server (`/api/auth`).
3. The client identifies itself with a Client ID Metadata Document (preferred) or Dynamic Client Registration (fallback). ChatGPT uses a Client ID Metadata Document.
4. The user signs in on `/login`, picks a company if they have more than one, and allows access on `/consent`.
5. The client receives an access token and sends it with every `/mcp` request.

## Identity, Companies and Roles

| Value | Where it comes from |
| --- | --- |
| User ID | `sub` claim of the verified token |
| Company ID | `org_id` claim of the verified token |
| Role | Looked up in the D1 `member` table on every request |

- A first sign-up creates a personal company, and its creator is `admin`.
- A removed member gets `403` on the next call, even with an unexpired token.
- A demoted admin loses `list_company_members` on the next call.

## Tenant Isolation

Every note is stored as `org:<orgId>:user:<userId>:note:<noteId>`. Both IDs come from the verified token, never from a tool argument, so one user cannot read or delete another user's note by guessing its ID.

## Tools and Access

| Tool | Who can call it |
| --- | --- |
| `list_notes`, `get_note`, `create_note`, `delete_note` | Any signed-in member, own notes only |
| `list_company_members` | Company admins only; members get a `Forbidden (403)` error |

## Security Checks

- **Token:** `/mcp` requires a valid bearer token issued for this server's `/mcp` resource.
- **Secrets:** `BETTER_AUTH_SECRET` is a Worker secret and is not committed.
- **CORS:** Open only on the public OAuth and discovery endpoints and on `/mcp`, which requires a token.
- **Pages:** Consent and sign-in pages cannot be framed (`X-Frame-Options: DENY`) and escape displayed values.
- **CIMD fetcher:** HTTPS only, public hosts, no redirects (301, 302, 303, 307, 308), `304` allowed.

## Testing

`npm test`: 5 of 5 tests pass.

Two tests first failed because the test file did not match Better Auth 1.7.30:

- The authorization server is `<origin>/api/auth`, not `<origin>`.
- A client with a `127.0.0.1` redirect URI must register with `application_type: "native"`.
- Sign-in and consent requests in the test needed an `Origin` header, as a browser sends one.

## Client Verification

- **Claude (`claude.png`):** Connected `Sajidahaider889 MCP` to the live URL, signed in, saved note `note_37c2886c4995` for Karachi Foods, listed it, and ran `list_company_members` (1 member, role `admin`).
- **ChatGPT (`chatgpt.png`):** Connected to the live URL, created note `note_8abd6fadbb50` ("Pricing follow up next week", category `follow_up`) for Karachi Foods, and listed notes.

## Practice Questions

Answered with Claude's help.

Practice: 1 B, 2 C, 3 D, 4 A, 5 B, 6 C, 7 A, 8 D, 9 C, 10 A, 11 B, 12 D, 13 C, 14 B, 15 A.

## Reflection

- **What I learned:** I learned how OAuth sign-in protects an MCP server, how the token tells the tools who is calling, and how company and user IDs keep each person's notes separate.

- **What was hard and how I got past it:** Running the tests and deploying were difficult. Two tests failed at first, and the first deploy stopped because the secret was missing. I fixed the test file and deployed again with the secret.

- **What I will learn next on my own:** I will learn relational databases and normal forms with Neon before starting Step 05.
