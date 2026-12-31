import type { UserOrganizationSummary } from "./tenant.ts";

function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function pageShell(title: string, body: string): Response {
	const html = `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />
	<title>${escapeHtml(title)} — Stockroom Sales</title>
	<style>
		:root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
		body { margin: 0; padding: 2rem 1rem; display: flex; justify-content: center; background: #0f172a; color: #e2e8f0; min-height: 100vh; }
		.card { width: 100%; max-width: 440px; background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 1.75rem; box-shadow: 0 10px 30px rgba(0,0,0,.35); align-self: flex-start; }
		h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
		p.sub { color: #94a3b8; font-size: 0.9rem; margin: 0 0 1.25rem; line-height: 1.45; }
		.tabs { display: flex; gap: 0.5rem; margin-bottom: 1rem; }
		.tab { flex: 1; padding: 0.55rem; border: 1px solid #334155; background: #0f172a; color: #cbd5e1; border-radius: 8px; cursor: pointer; font-weight: 600; }
		.tab.active { background: #2563eb; border-color: #2563eb; color: #fff; }
		label { display: block; font-size: 0.85rem; margin: 0.75rem 0 0.3rem; color: #cbd5e1; }
		input, select { width: 100%; box-sizing: border-box; padding: 0.6rem 0.75rem; border-radius: 8px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 0.95rem; }
		button.primary { width: 100%; margin-top: 1.15rem; padding: 0.7rem; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-weight: 600; font-size: 0.95rem; cursor: pointer; }
		button.secondary { width: 100%; margin-top: 0.6rem; padding: 0.65rem; border: 1px solid #475569; border-radius: 8px; background: transparent; color: #cbd5e1; font-weight: 600; font-size: 0.9rem; cursor: pointer; }
		.error { margin-top: 0.85rem; padding: 0.65rem 0.75rem; border-radius: 8px; background: rgba(239,68,68,.15); border: 1px solid #ef4444; color: #fecaca; font-size: 0.875rem; display: none; }
		.meta { background: #0f172a; border: 1px solid #334155; border-radius: 8px; padding: 0.85rem; font-size: 0.875rem; margin: 1rem 0; }
		.meta div { margin: 0.3rem 0; word-break: break-all; }
		.badge { display: inline-block; padding: 0.15rem 0.45rem; border-radius: 6px; background: #334155; font-size: 0.78rem; margin: 0.15rem 0.25rem 0.15rem 0; }
	</style>
</head>
<body>
	<main class="card">
		${body}
	</main>
</body>
</html>`;

	return new Response(html, {
		status: 200,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Frame-Options": "DENY",
		},
	});
}

export function renderLoginPage(): Response {
	return pageShell(
		"Sign In",
		`<h1>Stockroom Sales</h1>
		<p class="sub">Sign in or create an account to connect your personal Stockroom company workspace.</p>
		<div class="tabs">
			<button type="button" class="tab active" id="tab-signin">Sign In</button>
			<button type="button" class="tab" id="tab-signup">Create Account</button>
		</div>
		<form id="auth-form">
			<div id="name-wrap" style="display:none">
				<label for="name">Full name</label>
				<input id="name" name="name" type="text" autocomplete="name" placeholder="Sajida Haider" />
			</div>
			<label for="email">Work email</label>
			<input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" />
			<label for="password">Password</label>
			<input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="At least 8 characters" />
			<button type="submit" class="primary" id="submit-btn">Sign In &amp; Continue</button>
			<div class="error" id="error-box"></div>
		</form>
		<script>
			let mode = "signin";
			const tabSignin = document.getElementById("tab-signin");
			const tabSignup = document.getElementById("tab-signup");
			const nameWrap = document.getElementById("name-wrap");
			const nameInput = document.getElementById("name");
			const submitBtn = document.getElementById("submit-btn");
			const errorBox = document.getElementById("error-box");
			const form = document.getElementById("auth-form");

			function setMode(next) {
				mode = next;
				tabSignin.classList.toggle("active", mode === "signin");
				tabSignup.classList.toggle("active", mode === "signup");
				nameWrap.style.display = mode === "signup" ? "block" : "none";
				nameInput.required = mode === "signup";
				submitBtn.textContent = mode === "signup" ? "Create Account & Continue" : "Sign In & Continue";
				errorBox.style.display = "none";
			}
			tabSignin.addEventListener("click", () => setMode("signin"));
			tabSignup.addEventListener("click", () => setMode("signup"));

			form.addEventListener("submit", async (e) => {
				e.preventDefault();
				errorBox.style.display = "none";
				submitBtn.disabled = true;
				try {
					const email = document.getElementById("email").value.trim();
					const password = document.getElementById("password").value;
					const name = nameInput.value.trim();
					const endpoint = mode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
					const payload = mode === "signup" ? { name, email, password } : { email, password };
					const res = await fetch(endpoint, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(payload),
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok) {
						throw new Error(data.message || data.error_description || "Authentication failed");
					}
					const oauthQuery = window.location.search.replace(/^\\?/, "");
					const params = new URLSearchParams(oauthQuery);
					if (params.get("client_id")) {
						const contRes = await fetch("/api/auth/oauth2/continue", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify(mode === "signup" ? { created: true, oauth_query: oauthQuery } : { selected: true, oauth_query: oauthQuery }),
						});
						const contData = await contRes.json().catch(() => ({}));
						if (!contRes.ok || !contData.url) {
							throw new Error(contData.message || contData.error_description || "Could not continue OAuth flow");
						}
						window.location.href = contData.url;
					} else {
						const next = params.get("next");
						if (next && next.startsWith("/") && !next.startsWith("//")) {
							window.location.href = next;
						} else {
							submitBtn.textContent = "Signed in!";
						}
					}
				} catch (err) {
					errorBox.textContent = err instanceof Error ? err.message : String(err);
					errorBox.style.display = "block";
					submitBtn.disabled = false;
				}
			});
		</script>`,
	);
}

export function renderSelectCompanyPage(orgs: UserOrganizationSummary[]): Response {
	const optionsHtml = orgs
		.map(
			(org) =>
				`<option value="${escapeHtml(org.organizationId)}">${escapeHtml(org.name)} (${escapeHtml(org.role)})</option>`,
		)
		.join("");

	return pageShell(
		"Choose Company",
		`<h1>Choose a Stockroom Company</h1>
		<p class="sub">Pick which company workspace this MCP connection can access.</p>
		<form id="org-form">
			<label for="org-select">Company</label>
			<select id="org-select" required>${optionsHtml}</select>
			<button type="submit" class="primary" id="continue-btn">Continue with Selected Company</button>
			<div class="error" id="error-box"></div>
		</form>
		<script>
			const form = document.getElementById("org-form");
			const btn = document.getElementById("continue-btn");
			const errorBox = document.getElementById("error-box");
			form.addEventListener("submit", async (e) => {
				e.preventDefault();
				errorBox.style.display = "none";
				btn.disabled = true;
				try {
					const organizationId = document.getElementById("org-select").value;
					const activeRes = await fetch("/api/auth/organization/set-active", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ organizationId }),
					});
					if (!activeRes.ok) {
						throw new Error("Could not select company");
					}
					const oauthQuery = window.location.search.replace(/^\\?/, "");
					const contRes = await fetch("/api/auth/oauth2/continue", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ postLogin: true, oauth_query: oauthQuery }),
					});
					const contData = await contRes.json().catch(() => ({}));
					if (!contRes.ok || !contData.url) {
						throw new Error(contData.message || contData.error_description || "Could not continue OAuth flow");
					}
					window.location.href = contData.url;
				} catch (err) {
					errorBox.textContent = err instanceof Error ? err.message : String(err);
					errorBox.style.display = "block";
					btn.disabled = false;
				}
			});
		</script>`,
	);
}

export function renderConsentPage(params: {
	clientId: string;
	scopes: string[];
	userEmail: string;
	companyName?: string;
}): Response {
	const scopeBadges = params.scopes
		.map((s) => `<span class="badge">${escapeHtml(s)}</span>`)
		.join("");

	return pageShell(
		"Authorize Connector",
		`<h1>Authorize MCP Connector</h1>
		<p class="sub">Review the client and company access before granting a token.</p>
		<div class="meta">
			<div><strong>Signed in as:</strong> ${escapeHtml(params.userEmail)}</div>
			${params.companyName ? `<div><strong>Company:</strong> ${escapeHtml(params.companyName)}</div>` : ""}
			<div><strong>Client:</strong> ${escapeHtml(params.clientId || "Unknown client")}</div>
			<div><strong>Requested scopes:</strong><br/>${scopeBadges || '<span class="badge">default</span>'}</div>
		</div>
		<button type="button" class="primary" id="allow-btn">Allow Access</button>
		<button type="button" class="secondary" id="deny-btn">Deny</button>
		<div class="error" id="error-box"></div>
		<script>
			const allowBtn = document.getElementById("allow-btn");
			const denyBtn = document.getElementById("deny-btn");
			const errorBox = document.getElementById("error-box");

			async function submitConsent(accept) {
				errorBox.style.display = "none";
				allowBtn.disabled = true;
				denyBtn.disabled = true;
				try {
					const oauthQuery = window.location.search.replace(/^\\?/, "");
					const res = await fetch("/api/auth/oauth2/consent", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ accept, oauth_query: oauthQuery }),
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok || !data.url) {
						throw new Error(data.message || data.error_description || "Consent request failed");
					}
					window.location.href = data.url;
				} catch (err) {
					errorBox.textContent = err instanceof Error ? err.message : String(err);
					errorBox.style.display = "block";
					allowBtn.disabled = false;
					denyBtn.disabled = false;
				}
			}

			allowBtn.addEventListener("click", () => submitConsent(true));
			denyBtn.addEventListener("click", () => submitConsent(false));
		</script>`,
	);
}

export function renderAcceptInvitationPage(params: {
	invitationId: string;
	userEmail: string;
	message?: string;
	done?: { companyName: string; role: string };
}): Response {
	if (params.done) {
		return pageShell(
			"Invitation accepted",
			`<h1>You joined ${escapeHtml(params.done.companyName)}</h1>
			<p class="sub">Your role is <strong>${escapeHtml(params.done.role)}</strong>. Reconnect your connector and choose this company to work in it.</p>`,
		);
	}
	return pageShell(
		"Accept invitation",
		`<h1>Accept your invitation</h1>
		<p class="sub">You are signed in as <strong>${escapeHtml(params.userEmail)}</strong>. An invitation only works for the email address it was sent to.</p>
		${params.message ? `<div class="error" style="display:block">${escapeHtml(params.message)}</div>` : ""}
		<form method="POST" action="/accept-invitation">
			<input type="hidden" name="id" value="${escapeHtml(params.invitationId)}" />
			<button class="primary" type="submit">Accept invitation</button>
		</form>`,
	);
}
