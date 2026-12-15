import { z } from "zod";

export const NOTE_CATEGORIES = ["call", "follow_up", "pricing", "support", "general"] as const;

export const NoteCategorySchema = z.enum(NOTE_CATEGORIES);
export type NoteCategory = z.infer<typeof NoteCategorySchema>;

export const NoteIdSchema = z
	.string()
	.trim()
	.regex(
		/^note_[a-z0-9-]+$/,
		"Note ID must start with 'note_' followed by lowercase alphanumeric characters or hyphens.",
	);

export const NoteSchema = z.object({
	id: NoteIdSchema.describe("Unique note identifier (format: 'note_<id>')."),
	account: z.string().describe("Customer or distributor account name."),
	title: z.string().describe("Short title summarizing the note."),
	body: z.string().describe("Full account note text."),
	category: NoteCategorySchema.describe("Note category."),
	createdAt: z.string().describe("ISO-8601 creation timestamp."),
	updatedAt: z.string().describe("ISO-8601 last-updated timestamp."),
});

export type Note = z.infer<typeof NoteSchema>;

export const NoteSummarySchema = z.object({
	id: NoteIdSchema.describe("Unique note identifier."),
	account: z.string().describe("Customer or distributor account name."),
	title: z.string().describe("Short title summarizing the note."),
	category: NoteCategorySchema.describe("Note category."),
	updatedAt: z.string().describe("ISO-8601 last-updated timestamp."),
	snippet: z.string().describe("Short preview of the note body (call get_note for full text)."),
});

export type NoteSummary = z.infer<typeof NoteSummarySchema>;

export interface TenantNoteScope {
	orgId: string;
	userId: string;
}

const SNIPPET_MAX_LENGTH = 100;

function toKvPrefix(scope: TenantNoteScope): string {
	return `org:${scope.orgId}:user:${scope.userId}:note:`;
}

export function toKvKey(scope: TenantNoteScope, id: string): string {
	return `${toKvPrefix(scope)}${id}`;
}

function toIdFromKvKey(scope: TenantNoteScope, key: string): string {
	const prefix = toKvPrefix(scope);
	return key.startsWith(prefix) ? key.slice(prefix.length) : key;
}

function makeSnippet(body: string): string {
	const normalized = body.replace(/\s+/g, " ").trim();
	if (normalized.length <= SNIPPET_MAX_LENGTH) {
		return normalized;
	}
	return `${normalized.slice(0, SNIPPET_MAX_LENGTH - 1)}…`;
}

function toSummary(note: Note): NoteSummary {
	return {
		id: note.id,
		account: note.account,
		title: note.title,
		category: note.category,
		updatedAt: note.updatedAt,
		snippet: makeSnippet(note.body),
	};
}

function parseSummaryMetadata(
	scope: TenantNoteScope,
	keyName: string,
	metadata: unknown,
): NoteSummary | null {
	if (!metadata || typeof metadata !== "object") {
		return null;
	}
	const parsed = NoteSummarySchema.safeParse({
		id: toIdFromKvKey(scope, keyName),
		...(metadata as Record<string, unknown>),
	});
	return parsed.success ? parsed.data : null;
}

export async function createNote(
	kv: KVNamespace,
	scope: TenantNoteScope,
	input: {
		account: string;
		title: string;
		body: string;
		category: NoteCategory;
	},
): Promise<Note> {
	const now = new Date().toISOString();
	const id = `note_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
	const note: Note = {
		id,
		account: input.account,
		title: input.title,
		body: input.body,
		category: input.category,
		createdAt: now,
		updatedAt: now,
	};
	const summary = toSummary(note);

	// Scope every KV key to org:<orgId>:user:<userId>:note:<noteId> so users never reach another tenant's or user's notes.
	await kv.put(toKvKey(scope, id), JSON.stringify(note), {
		metadata: {
			account: summary.account,
			title: summary.title,
			category: summary.category,
			updatedAt: summary.updatedAt,
			snippet: summary.snippet,
		},
	});

	return note;
}

export async function getNote(
	kv: KVNamespace,
	scope: TenantNoteScope,
	id: string,
): Promise<Note | null> {
	const raw = await kv.get(toKvKey(scope, id));
	if (!raw) {
		return null;
	}
	const parsed = NoteSchema.safeParse(JSON.parse(raw));
	return parsed.success ? parsed.data : null;
}

export async function deleteNote(
	kv: KVNamespace,
	scope: TenantNoteScope,
	id: string,
): Promise<Note | null> {
	const existing = await getNote(kv, scope, id);
	if (!existing) {
		return null;
	}
	await kv.delete(toKvKey(scope, id));
	return existing;
}

export async function listNotes(
	kv: KVNamespace,
	scope: TenantNoteScope,
	options: {
		category?: NoteCategory;
		account?: string;
		limit: number;
		cursor?: string;
	},
): Promise<{
	notes: NoteSummary[];
	nextCursor: string | null;
	hasMore: boolean;
}> {
	const prefix = toKvPrefix(scope);
	const accountFilter = options.account?.toLowerCase();
	const hasFilter = Boolean(options.category || accountFilter);

	if (!hasFilter) {
		const page = await kv.list({
			prefix,
			limit: options.limit,
			cursor: options.cursor,
		});
		const notes: NoteSummary[] = [];
		for (const key of page.keys) {
			const fromMeta = parseSummaryMetadata(scope, key.name, key.metadata);
			if (fromMeta) {
				notes.push(fromMeta);
				continue;
			}
			const full = await getNote(kv, scope, toIdFromKvKey(scope, key.name));
			if (full) {
				notes.push(toSummary(full));
			}
		}
		const nextCursor = page.list_complete ? null : (page.cursor ?? null);
		return {
			notes,
			nextCursor,
			hasMore: !page.list_complete && nextCursor !== null,
		};
	}

	const notes: NoteSummary[] = [];
	let currentCursor = options.cursor;
	let exhausted = false;

	while (notes.length < options.limit && !exhausted) {
		const page = await kv.list({
			prefix,
			limit: 100,
			cursor: currentCursor,
		});

		for (const key of page.keys) {
			let summary = parseSummaryMetadata(scope, key.name, key.metadata);
			if (!summary) {
				const full = await getNote(kv, scope, toIdFromKvKey(scope, key.name));
				summary = full ? toSummary(full) : null;
			}
			if (!summary) {
				continue;
			}
			if (options.category && summary.category !== options.category) {
				continue;
			}
			if (accountFilter && !summary.account.toLowerCase().includes(accountFilter)) {
				continue;
			}
			notes.push(summary);
			if (notes.length >= options.limit) {
				break;
			}
		}

		if (page.list_complete || !page.cursor) {
			exhausted = true;
			currentCursor = undefined;
		} else {
			currentCursor = page.cursor;
		}
	}

	return {
		notes,
		nextCursor: currentCursor ?? null,
		hasMore: !exhausted && currentCursor !== undefined,
	};
}
