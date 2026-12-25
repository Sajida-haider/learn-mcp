import { validateClientIdUrl } from "@better-auth/cimd";
import { classifyHost, isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Workers-compatible Client ID Metadata Document (CIMD) resource fetcher.
 *
 * Enforces HTTPS + public-routable hosts, disables automatic redirects,
 * explicitly rejects HTTP redirects (301, 302, 303, 307, 308), and lets
 * 304 Not Modified responses pass through so Better Auth's CIMD plugin can
 * revalidate cached metadata documents with `If-None-Match`.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
	const webRequest = new Request(input, init);
	const url = new URL(webRequest.url);

	if (webRequest.method !== "GET" && webRequest.method !== "HEAD") {
		throw new TypeError("CIMD fetcher supports only GET and HEAD requests");
	}

	if (url.protocol !== "https:") {
		throw new TypeError("CIMD metadata URL must use HTTPS");
	}

	const urlError = validateClientIdUrl(url.toString());
	if (urlError) {
		throw new TypeError(`Invalid CIMD metadata URL: ${urlError}`);
	}

	const hostKind = classifyHost(url.hostname);
	if (hostKind.literal !== "fqdn" && hostKind.kind !== "public") {
		throw new TypeError("CIMD metadata IP literal must be public-routable");
	}
	if (!isPublicRoutableHost(url.hostname) && hostKind.literal !== "fqdn") {
		throw new TypeError("CIMD metadata host must be public-routable");
	}

	const response = await fetch(webRequest, {
		...init,
		redirect: "manual",
	});

	if (
		// @cloudflare/workers-types omits "opaqueredirect" from ResponseType, though redirect: "manual" can yield it.
		(response.type as string) === "opaqueredirect" ||
		REDIRECT_STATUSES.has(response.status) ||
		(response.status >= 300 && response.status < 400 && response.status !== 304)
	) {
		await response.body?.cancel().catch(() => {});
		throw new TypeError(
			`CIMD metadata fetch refused HTTP redirect (${response.status || "opaque"})`,
		);
	}

	if (response.status === 304) {
		await response.body?.cancel().catch(() => {});
		return new Response(null, {
			status: 304,
			statusText: response.statusText || "Not Modified",
			headers: response.headers,
		});
	}

	return response;
};
