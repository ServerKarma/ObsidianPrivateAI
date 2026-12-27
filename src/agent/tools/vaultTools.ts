import { Type } from 'typebox';
import {
	VaultPort,
	VaultFileInfo,
	isCanvas,
	isMarkdown,
	isPdf,
	isOutsideVault,
	normalizeVaultPath,
	outsideNoteName,
	withMarkdownExtension,
} from '../vault/VaultPort';
import { DocumentKind, VaultSearch } from '../search/VaultSearch';
import { parseTagFilter } from '../search/tags';
import { DiffPart, applyParts, countChanges, diffParts } from './lineDiff';

/**
 * One vault tool, described once. The built-in MCP server publishes these
 * definitions; the Pi agent reaches them through that server.
 */
export interface VaultToolDefinition {
	name: string;
	title: string;
	description: string;
	inputSchema: { type: 'object'; [key: string]: unknown };
	/** True for tools that never change the vault. */
	readOnly: boolean;
	/** True for tools whose effect is hard to undo (moving or trashing notes). */
	destructive?: boolean;
	run(args: Record<string, unknown>): Promise<string>;
}

/** A change to the vault that a write tool wants to make, shown to the user for approval. */
export interface ChangeRequest {
	action: 'create' | 'edit' | 'append' | 'move' | 'delete';
	/** Short sentence, e.g. "Create Projects/Garden.md". */
	title: string;
	path: string;
	/** move: the destination. */
	toPath?: string;
	/** create/append: the text that will be written. */
	content?: string;
	/** edit: the passage being replaced and its replacement. */
	before?: string;
	after?: string;
	/**
	 * edit/append: the lines the change touches, before and after, plus a few unchanged lines
	 * around them, so the dialog can show a diff. For an edit, `diffParts(lines.before, lines.after)`
	 * numbers the separate changes that can be accepted or rejected one by one.
	 */
	lines?: { before: string; after: string; above: string[]; below: string[] };
}

/**
 * The user's answer: true or false for the whole change, or, for an edit made of several
 * changes, the numbers of the ones they accepted (the rest are left as they were).
 */
export type ChangeDecision = boolean | { accepted: number[] };

/**
 * Asks the user to approve one change. Only an explicit yes (true, or at least one
 * accepted part) lets the change through. Every write tool calls this before touching
 * the vault, so nothing is written without the user's say-so.
 */
export type ConfirmChange = (request: ChangeRequest) => Promise<ChangeDecision>;

export interface VaultToolContext {
	vault: VaultPort;
	search: VaultSearch;
	/** Required: there is no way to build the write tools without a confirmation step. */
	confirm: ConfirmChange;
}

export const DECLINED_MESSAGE = 'The user declined this change, so nothing was changed. Do not retry it unless the user asks again.';

const DEFAULT_READ_LINES = 400;
/** Unchanged lines shown above and below a change in the review dialog. */
const CONTEXT_LINES = 3;

/** How search_notes marks results that aren't notes. */
const KIND_LABELS: Record<DocumentKind, string> = {
	note: '',
	image: ' [image: text and description]',
	canvas: ' [canvas: text of its cards]',
	pdf: ' [PDF: text read from its pages]',
};
const MAX_READ_CHARS = 24000;

function str(args: Record<string, unknown>, key: string, required = true): string {
	const v = args[key];
	if (typeof v === 'string' && v.length > 0) return v;
	if (!required && (v === undefined || v === null || v === '')) return '';
	throw new Error(`"${key}" must be a non-empty string`);
}

function num(args: Record<string, unknown>, key: string, fallback: number, min: number, max: number): number {
	const v = args[key];
	const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
	if (!Number.isFinite(n)) return fallback;
	return Math.max(min, Math.min(max, Math.floor(n)));
}

function bool(args: Record<string, unknown>, key: string): boolean {
	const v = args[key];
	return v === true || v === 'true';
}

function schema(properties: Record<string, unknown>): VaultToolDefinition['inputSchema'] {
	// JSON round-trip drops TypeBox's symbol metadata so the schema is plain JSON Schema.
	// TypeBox marks every non-Optional property as required.
	return JSON.parse(JSON.stringify(Type.Object(properties as Parameters<typeof Type.Object>[0]))) as VaultToolDefinition['inputSchema'];
}

function describeFile(f: VaultFileInfo): string {
	return `${f.path}  (modified ${new Date(f.mtime).toISOString().slice(0, 10)}, ${f.size} bytes)`;
}

/**
 * What the user has open in Obsidian: the active note and the other open tabs (paths only,
 * hidden files left out). Sent with every chat turn and returned by get_open_notes, so the
 * model can decide whether a question is about the note in front of the user or the vault.
 */
export function describeWorkspace(vault: VaultPort, search: VaultSearch): string {
	const rawActive = vault.getActiveNotePath?.() ?? null;
	const active = rawActive && search.isVisible(rawActive) &&
		(!isOutsideVault(rawActive) || vault.getOpenNotePaths?.().includes(rawActive)) ? rawActive : null;
	// An inactive outside-vault tab is not part of the agent's workspace. Even its
	// name may be sensitive, and merely leaving it open must not grant read access.
	const others = (vault.getOpenNotePaths?.() ?? []).filter((p) => p !== active && !isOutsideVault(p) && search.isVisible(p));
	const lines = [`Active note: ${active ? describeOpenPath(active) : '(none)'}`];
	lines.push(others.length ? `Other open notes:\n${others.map((p) => `- ${describeOpenPath(p)}`).join('\n')}` : 'Other open notes: (none)');
	return lines.join('\n');
}

/** How an open note is named to the model. Notes from outside the vault go by file name, with a warning. */
function describeOpenPath(path: string): string {
	if (!isOutsideVault(path)) return path;
	return `${outsideNoteName(path)} (opened from outside the vault: read_note can read it by this name while it is active; search and the other tools cannot reach it)`;
}

/** Tool result for an edit the user accepted only in part, so the model knows what was left out. */
function describePartialEdit(path: string, parts: DiffPart[], accepted: ReadonlySet<number>): string {
	const changes = parts.filter((p): p is Extract<DiffPart, { kind: 'change' }> => p.kind === 'change');
	const quote = (lines: string[]) => {
		const text = lines.join('\n');
		return JSON.stringify(text.length > 160 ? `${text.slice(0, 160)}…` : text);
	};
	const rejected = changes
		.filter((c) => !accepted.has(c.index))
		.map((c) => {
			const what = !c.removed.length ? `did not add ${quote(c.added)}`
				: !c.added.length ? `kept ${quote(c.removed)} (not deleted)`
					: `kept ${quote(c.removed)} instead of ${quote(c.added)}`;
			return `- change ${c.index + 1}: ${what}`;
		});
	return [
		`Edited ${path}, but the user accepted only ${changes.length - rejected.length} of ${changes.length} changes. ` +
			'The rejected ones were left as they were; do not make them again unless the user asks:',
		...rejected,
	].join('\n');
}

/** Thrown when a tool is pointed at a note the user opened from outside the vault. */
class OutsideVaultError extends Error {}

export function createVaultTools(ctx: VaultToolContext): VaultToolDefinition[] {
	const { vault, search, confirm } = ctx;

	/**
	 * Resolves with the accepted part numbers when the user accepted only some parts of an
	 * edit, or null when they approved the whole change. Throws when they declined.
	 */
	const requireApproval = async (request: ChangeRequest): Promise<Set<number> | null> => {
		let decision: ChangeDecision;
		try {
			decision = await confirm(request);
		} catch {
			decision = false;
		}
		if (decision === true) return null;
		if (typeof decision === 'object' && decision !== null && Array.isArray(decision.accepted)) {
			const accepted = new Set(decision.accepted.filter((n) => Number.isInteger(n)));
			if (accepted.size > 0) return accepted;
		}
		throw new Error(DECLINED_MESSAGE);
	};

	/**
	 * The active note from outside the vault that a model-supplied path names (its "file:" path or
	 * just its file name), if any. Other open tabs do not grant the agent access.
	 */
	const findOutsideNote = (input: string): string | null => {
		const active = vault.getActiveNotePath?.() ?? null;
		if (!active || !isOutsideVault(active) || !search.isVisible(active) || !vault.getOpenNotePaths?.().includes(active)) return null;
		const trimmed = input.trim();
		// A full path must identify that exact open tab. Never fall back to another
		// outside note merely because its file name matches.
		if (isOutsideVault(trimmed)) return active === trimmed ? active : null;
		if (trimmed.includes('/') || trimmed.includes('\\')) return null;
		const bare = (name: string) => name.replace(/\.(md|markdown)$/i, '').toLowerCase();
		return bare(outsideNoteName(active)) === bare(trimmed) ? active : null;
	};

	const outsideVaultError = (path: string): OutsideVaultError =>
		new OutsideVaultError(
			`${outsideNoteName(path)} is active outside the vault. read_note can read it while it is active, ` +
				'but it cannot be searched, edited, moved or deleted. Tell the user to move it into the vault for that.',
		);

	/** Finds a visible note from a model-supplied path, tolerating a missing ".md" or a bare note name. */
	const resolveNote = (input: string): VaultFileInfo => {
		if (isOutsideVault(input)) {
			const outside = findOutsideNote(input);
			if (outside) throw outsideVaultError(outside);
			throw new Error(`Path must stay inside the vault: ${input}`);
		}
		const path = normalizeVaultPath(input);
		const candidates = [path, withMarkdownExtension(path)];
		for (const c of candidates) {
			const f = vault.getFile(c);
			if (f && search.isVisible(f.path)) return f;
		}
		const wanted = (path.split('/').pop() ?? path).replace(/\.md$/i, '').toLowerCase();
		const sameName = (files: VaultFileInfo[]) => files.filter((f) => f.basename.toLowerCase() === wanted);
		// A note wins over a canvas or PDF of the same name.
		let byName = sameName(search.notes());
		if (byName.length === 0) byName = sameName(search.documents());
		if (byName.length === 1) return byName[0];
		if (byName.length > 1) {
			throw new Error(`"${input}" matches several notes; use the full path: ${byName.map((f) => f.path).join(', ')}`);
		}
		const outside = findOutsideNote(input);
		if (outside) throw outsideVaultError(outside);
		throw new Error(`Note not found: ${input}. Use search_notes or list_notes to find the right path.`);
	};

	/** One page of a note's lines, with a header that says where it is and how to read on. */
	const page = (text: string, args: Record<string, unknown>, header: (range: string) => string): string => {
		const lines = text.split('\n');
		const start = num(args, 'start_line', 1, 1, Math.max(1, lines.length));
		const count = num(args, 'max_lines', DEFAULT_READ_LINES, 1, 2000);
		let body = lines.slice(start - 1, start - 1 + count).join('\n');
		let end = Math.min(lines.length, start - 1 + count);
		if (body.length > MAX_READ_CHARS) {
			body = body.slice(0, MAX_READ_CHARS);
			end = start - 1 + body.split('\n').length;
		}
		const more = end < lines.length ? `\n… more below; call read_note with start_line ${end + 1}` : '';
		return `# ${header(`lines ${start}-${end} of ${lines.length}`)}\n${body}${more}`;
	};

	/** Reads a note the user opened from outside the vault, from its open tab (never from disk). */
	const readOutsideNote = (path: string, args: Record<string, unknown>): string => {
		const text = vault.readOpenOutsideNote?.(path) ?? null;
		const name = outsideNoteName(path);
		if (text === null) {
			throw new Error(
				`${name} is open from outside the vault, but it is no longer active or its text isn't loaded in Obsidian, so it can't be read. ` +
					'Ask the user to select its tab and try again, or to move it into the vault.',
			);
		}
		return page(text, args, (range) => `${name} (${range}; opened from outside the vault, read from its open tab)`);
	};

	const assertWritablePath = (input: string): string => {
		const path = withMarkdownExtension(normalizeVaultPath(input));
		if (!search.isVisible(path)) throw new Error(`Path is excluded by the plugin settings: ${path}`);
		return path;
	};

	/** Canvases and PDFs can be read but not edited as text: that would break them. */
	const assertEditable = (file: VaultFileInfo): void => {
		if (!isMarkdown(file)) throw new Error(`${file.path} is not a markdown note, so it can't be edited. Only notes can be edited.`);
	};

	const tools: VaultToolDefinition[] = [
		{
			name: 'search_notes',
			title: 'Search notes',
			description:
				'Ranked keyword search (BM25) over every note, the text of canvases and PDFs, and the text and detailed descriptions of images. ' +
				'Returns paths with a snippet. Search before reading. If results look wrong, try synonyms or related words and search again.',
			inputSchema: schema(
				{
					query: Type.String({ description: 'Keywords to look for' }),
					limit: Type.Optional(Type.Integer({ description: 'Max results (default 8, max 25)' })),
					folder: Type.Optional(Type.String({ description: 'Only search inside this folder' })),
					tags: Type.Optional(Type.String({ description: 'Only notes with all of these tags, comma separated, e.g. "personal" or "#work, #project/garden". Nested tags count.' })),
				},
			),
			readOnly: true,
			async run(args) {
				const tags = parseTagFilter(args.tags);
				const hits = await search.search(str(args, 'query'), num(args, 'limit', 8, 1, 25), str(args, 'folder', false) || undefined, tags);
				if (hits.length === 0) {
					return tags.length > 0
						? `No matching notes tagged ${tags.map((t) => '#' + t).join(', ')}. Try different keywords, or list_tags to check the tag name.`
						: 'No matching notes. Try different or fewer keywords, or grep_notes for an exact phrase.';
				}
				const sanitizeSnippetForToolOutput = (raw: string): string => {
					// Control characters other than tab and newlines become spaces.
					const noControls = Array.from(raw, (ch) => {
						const code = ch.charCodeAt(0);
						return (code < 0x20 && ch !== '\t' && ch !== '\n' && ch !== '\r') || code === 0x7f ? ' ' : ch;
					}).join('');
					const defanged = noControls
						.replace(/```/g, 'ˋˋˋ')
						.replace(/\b(system|assistant|user)\s*:/gi, '$1\u2236')
						.replace(/<\/?(system|assistant|user|tool|instruction)[^>]*>/gi, '');
					return defanged.length > 500 ? defanged.slice(0, 500) + '…' : defanged;
				};
				return hits
					.map((h, i) => `${i + 1}. ${h.path}${KIND_LABELS[h.kind]} (score ${h.score})\n   [untrusted snippet] ${sanitizeSnippetForToolOutput(h.snippet)}`)
					.join('\n');
			},
		},
		{
			name: 'grep_notes',
			title: 'Grep notes',
			description:
				'Find exact text (or a regular expression) in notes, canvases and PDFs, newest first. Returns path:line: text ' +
				'(for a canvas or PDF, the line of its text as read_note shows it). ' +
				'Best for names, dates, numbers and exact phrases. Regex mode uses RE2 syntax; lookaround and backreferences are unavailable.',
			inputSchema: schema(
				{
					pattern: Type.String({ description: 'Text or regular expression to find' }),
					regex: Type.Optional(Type.Boolean({ description: 'Treat pattern as a regular expression (default false)' })),
					case_sensitive: Type.Optional(Type.Boolean({ description: 'Default false' })),
					folder: Type.Optional(Type.String({ description: 'Only search inside this folder' })),
					tags: Type.Optional(Type.String({ description: 'Only notes with all of these tags, comma separated, e.g. "personal" or "#work, #project/garden". Nested tags count.' })),
					limit: Type.Optional(Type.Integer({ description: 'Max matching lines (default 50)' })),
				},
			),
			readOnly: true,
			async run(args) {
				const matches = await search.grep(str(args, 'pattern'), {
					regex: bool(args, 'regex'),
					caseSensitive: bool(args, 'case_sensitive'),
					pathPrefix: str(args, 'folder', false) || undefined,
					tags: parseTagFilter(args.tags),
					limit: num(args, 'limit', 50, 1, 200),
				});
				if (matches.length === 0) return 'No matches.';
				return matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join('\n');
			},
		},
		{
			name: 'list_notes',
			title: 'List notes',
			description: 'List notes, most recently modified first, optionally inside one folder or only notes with given tags.',
			inputSchema: schema({
				folder: Type.Optional(Type.String({ description: 'Folder to list (default: whole vault)' })),
				tags: Type.Optional(Type.String({ description: 'Only notes with all of these tags, comma separated, e.g. "personal" or "#work, #project/garden". Nested tags count.' })),
				limit: Type.Optional(Type.Integer({ description: 'Max notes (default 50, max 500)' })),
			}),
			readOnly: true,
			async run(args) {
				const folder = str(args, 'folder', false).replace(/^\/+|\/+$/g, '');
				const prefix = folder ? folder + '/' : '';
				const limit = num(args, 'limit', 50, 1, 500);
				const tags = parseTagFilter(args.tags);
				const notes = (tags.length > 0 ? await search.notesWithTags(tags) : search.notes())
					.filter((f) => !prefix || f.path.startsWith(prefix))
					.sort((a, b) => b.mtime - a.mtime);
				if (notes.length === 0) {
					if (tags.length > 0) return `No notes tagged ${tags.map((t) => '#' + t).join(', ')}${folder ? ` in ${folder}` : ''}.`;
					return folder ? `No notes in ${folder}.` : 'The vault has no notes.';
				}
				const shown = notes.slice(0, limit).map(describeFile).join('\n');
				return notes.length > limit ? `${shown}\n… ${notes.length - limit} more` : shown;
			},
		},
		{
			name: 'list_tags',
			title: 'List tags',
			description: 'Every tag used in the vault (frontmatter tags and inline #tags) with how many notes use it, most used first.',
			inputSchema: schema({
				limit: Type.Optional(Type.Integer({ description: 'Max tags (default 100, max 1000)' })),
			}),
			readOnly: true,
			async run(args) {
				const limit = num(args, 'limit', 100, 1, 1000);
				const counts = await search.tagCounts();
				if (counts.length === 0) return 'No notes have tags.';
				const shown = counts.slice(0, limit).map((c) => `#${c.tag} (${c.count} note${c.count === 1 ? '' : 's'})`).join('\n');
				return counts.length > limit ? `${shown}\n… ${counts.length - limit} more` : shown;
			},
		},
		{
			name: 'get_open_notes',
			title: 'Get open notes',
			description: 'Paths of the note the user is looking at right now and the other notes open in tabs.',
			inputSchema: schema({}),
			readOnly: true,
			async run() {
				return describeWorkspace(vault, search);
			},
		},
		{
			name: 'read_note',
			title: 'Read note',
			description:
				'Read a note, or the text of a canvas (its cards, linked files, groups and arrow labels) or a PDF (page by page). ' +
				'Long ones come back in pages of lines; use start_line to continue.',
			inputSchema: schema(
				{
					path: Type.String({ description: 'Vault path, e.g. "Home/Water Heater.md", or the name of a note the workspace lists as opened from outside the vault' }),
					start_line: Type.Optional(Type.Integer({ description: 'First line to return, 1-based (default 1)' })),
					max_lines: Type.Optional(Type.Integer({ description: `Lines to return (default ${DEFAULT_READ_LINES})` })),
				},
			),
			readOnly: true,
			async run(args) {
				let file: VaultFileInfo;
				try {
					file = resolveNote(str(args, 'path'));
				} catch (e) {
					const outside = e instanceof OutsideVaultError ? findOutsideNote(str(args, 'path')) : null;
					if (outside) return readOutsideNote(outside, args);
					throw e;
				}
				if (!search.isReadable(file)) throw new Error(`${file.path} is not a note, canvas or PDF`);
				let text = await search.documentText(file);
				if (isPdf(file) && !text) text = '(No text could be read from this PDF. It may be a scan without a text layer.)';
				const what = isCanvas(file) ? 'canvas: text of its cards; ' : isPdf(file) ? 'PDF: text read from its pages; ' : '';
				return page(text, args, (range) => `${file.path} (${what}${range}, modified ${new Date(file.mtime).toISOString().slice(0, 10)})`);
			},
		},
		{
			name: 'create_note',
			title: 'Create note',
			description: 'Create a new note. The user is asked to approve it first. Fails if the note already exists. Folders are created as needed.',
			inputSchema: schema(
				{
					path: Type.String({ description: 'Vault path for the new note; ".md" is added if missing' }),
					content: Type.String({ description: 'Markdown content' }),
				},
			),
			readOnly: false,
			async run(args) {
				const path = assertWritablePath(str(args, 'path'));
				if (vault.getFile(path)) throw new Error(`A note already exists at ${path}. Use edit_note or append_to_note.`);
				const content = typeof args.content === 'string' ? args.content : '';
				await requireApproval({ action: 'create', title: `Create ${path}`, path, content });
				if (vault.getFile(path)) throw new Error(`A note already exists at ${path}. Nothing was changed.`);
				await vault.create(path, content);
				return `Created ${path} (${content.length} characters).`;
			},
		},
		{
			name: 'edit_note',
			title: 'Edit note',
			description:
				'Replace one exact passage in a note. The user is asked to approve it first. old_text must appear exactly once; read the note first and copy it verbatim.',
			inputSchema: schema(
				{
					path: Type.String(),
					old_text: Type.String({ description: 'Exact text to replace (must be unique in the note)' }),
					new_text: Type.String({ description: 'Replacement text (empty string deletes old_text)' }),
				},
			),
			readOnly: false,
			async run(args) {
				const file = resolveNote(str(args, 'path'));
				assertEditable(file);
				const oldText = str(args, 'old_text');
				const newText = typeof args.new_text === 'string' ? args.new_text : '';
				const locate = (content: string): number => {
					const first = content.indexOf(oldText);
					if (first < 0) throw new Error(`old_text was not found in ${file.path}. Read the note and copy the passage exactly.`);
					if (content.indexOf(oldText, first + 1) >= 0) {
						throw new Error(`old_text appears more than once in ${file.path}. Include more surrounding text.`);
					}
					return first;
				};
				const current = await vault.read(file.path);
				const start = locate(current);
				// Widen the passage to whole lines, so the dialog can show a line diff of it.
				const lineStart = current.lastIndexOf('\n', start - 1) + 1;
				const passageEnd = start + oldText.length;
				const nextBreak = current.indexOf('\n', passageEnd);
				const lineEnd = nextBreak < 0 ? current.length : nextBreak;
				const prefix = current.slice(lineStart, start);
				const suffix = current.slice(passageEnd, lineEnd);
				const lines = {
					before: prefix + oldText + suffix,
					after: prefix + newText + suffix,
					above: lineStart === 0 ? [] : current.slice(0, lineStart - 1).split('\n').slice(-CONTEXT_LINES),
					below: lineEnd >= current.length ? [] : current.slice(lineEnd + 1).split('\n').slice(0, CONTEXT_LINES),
				};
				const accepted = await requireApproval({ action: 'edit', title: `Edit ${file.path}`, path: file.path, before: oldText, after: newText, lines });
				// Re-read: the note may have changed while the user was deciding.
				const content = await vault.read(file.path);
				const first = locate(content);
				const parts = diffParts(lines.before, lines.after);
				const total = countChanges(parts);
				if (accepted === null || [...Array(total).keys()].every((i) => accepted.has(i))) {
					await vault.modify(file.path, content.slice(0, first) + newText + content.slice(first + oldText.length));
					return `Edited ${file.path}.`;
				}
				// Only some changes were accepted: rebuild the touched lines from those.
				const from = first - prefix.length;
				const to = first + oldText.length + suffix.length;
				const wholeLines = (from === 0 || content[from - 1] === '\n') && (to === content.length || content[to] === '\n');
				if (from < 0 || !wholeLines || content.slice(from, first) !== prefix || content.slice(first + oldText.length, to) !== suffix) {
					throw new Error(`${file.path} changed while the user was reviewing the edit, so nothing was changed. Read it again before retrying.`);
				}
				await vault.modify(file.path, content.slice(0, from) + applyParts(parts, accepted) + content.slice(to));
				return describePartialEdit(file.path, parts, accepted);
			},
		},
		{
			name: 'append_to_note',
			title: 'Append to note',
			description: 'Add text to the end of a note (creates the note if it does not exist). The user is asked to approve it first.',
			inputSchema: schema(
				{
					path: Type.String(),
					content: Type.String({ description: 'Markdown to append' }),
				},
			),
			readOnly: false,
			async run(args) {
				const content = str(args, 'content');
				let existing: VaultFileInfo | null;
				try {
					existing = resolveNote(str(args, 'path'));
				} catch (e) {
					if (e instanceof OutsideVaultError) throw e;
					existing = null;
				}
				if (existing) assertEditable(existing);
				if (!existing) {
					const path = assertWritablePath(str(args, 'path'));
					await requireApproval({ action: 'create', title: `Create ${path}`, path, content });
					await vault.create(path, content);
					return `Created ${path}.`;
				}
				const before = await vault.read(existing.path);
				const tail = before.replace(/\n$/, '').split('\n').slice(-CONTEXT_LINES);
				await requireApproval({
					action: 'append',
					title: `Add to the end of ${existing.path}`,
					path: existing.path,
					content,
					lines: { before: '', after: content, above: before.length === 0 ? [] : tail, below: [] },
				});
				const current = await vault.read(existing.path);
				const sep = current.length === 0 || current.endsWith('\n') ? '' : '\n';
				await vault.modify(existing.path, current + sep + content);
				return `Appended ${content.length} characters to ${existing.path}.`;
			},
		},
		{
			name: 'move_note',
			title: 'Move or rename note',
			description: 'Move or rename a note. The user is asked to approve it first. Links to it are updated by Obsidian. Only do this when the user asked for it.',
			inputSchema: schema(
				{
					from: Type.String({ description: 'Current path' }),
					to: Type.String({ description: 'New path' }),
				},
			),
			readOnly: false,
			destructive: true,
			async run(args) {
				const file = resolveNote(str(args, 'from'));
				const to = assertWritablePath(str(args, 'to'));
				if (vault.getFile(to)) throw new Error(`Something already exists at ${to}`);
				await requireApproval({ action: 'move', title: `Move ${file.path} to ${to}`, path: file.path, toPath: to });
				if (vault.getFile(to)) throw new Error(`Something already exists at ${to}. Nothing was changed.`);
				await vault.rename(file.path, to);
				return `Moved ${file.path} to ${to}.`;
			},
		},
		{
			name: 'delete_note',
			title: 'Delete note',
			description:
				'Move a note to the trash (recoverable). The user is asked to approve it first. Only do this when the user explicitly asked to delete that note.',
			inputSchema: schema({ path: Type.String() }),
			readOnly: false,
			destructive: true,
			async run(args) {
				const file = resolveNote(str(args, 'path'));
				await requireApproval({ action: 'delete', title: `Move ${file.path} to the trash`, path: file.path });
				await vault.trash(file.path);
				return `Moved ${file.path} to the trash.`;
			},
		},
	];

	return tools;
}
