import { env } from "cloudflare:workers";

export interface CursorFilters {
	fromDate: string | null;
	toDate: string | null;
	customer: string | null;
	product: string | null;
}

export interface CursorPosition {
	orderDate: string;
	orderId: number;
	productId: number;
}

interface CursorPayload {
	v: 1;
	orgId: string;
	filters: CursorFilters;
	after: CursorPosition;
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
	const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
	const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
	const binary = atob(padded);
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function hmacKey(): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(env.BETTER_AUTH_SECRET),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
}

export async function encodeCursor(
	orgId: string,
	filters: CursorFilters,
	after: CursorPosition,
): Promise<string> {
	const payload: CursorPayload = { v: 1, orgId, filters, after };
	const body = new TextEncoder().encode(JSON.stringify(payload));
	const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), body));
	return `${toBase64Url(body)}.${toBase64Url(signature)}`;
}

export async function decodeCursor(
	cursor: string,
	orgId: string,
	filters: CursorFilters,
): Promise<CursorPosition> {
	const parts = cursor.split(".");
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		throw new Error("Invalid cursor.");
	}
	const body = fromBase64Url(parts[0]);
	const signature = fromBase64Url(parts[1]);
	const valid = await crypto.subtle.verify("HMAC", await hmacKey(), signature, body);
	if (!valid) throw new Error("Invalid cursor.");
	const payload = JSON.parse(new TextDecoder().decode(body)) as CursorPayload;
	if (
		payload.v !== 1 ||
		payload.orgId !== orgId ||
		JSON.stringify(payload.filters) !== JSON.stringify(filters)
	) {
		throw new Error("Invalid cursor.");
	}
	return payload.after;
}
