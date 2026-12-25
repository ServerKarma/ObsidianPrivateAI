/**
 * Line diff for the change review dialog: splits an edit into separate changes
 * (hunks) that the user can accept or reject one by one, and rebuilds the text
 * from the ones they accepted. Pure, so the tool and the dialog compute the same
 * hunks from the same text.
 */

/** Unchanged lines, or one change: consecutive removed lines replaced by consecutive added lines. */
export type DiffPart =
	| { kind: 'same'; lines: string[] }
	| { kind: 'change'; index: number; removed: string[]; added: string[] };

/** Above this many line pairs the middle of a big rewrite is shown as one change. */
const MAX_CELLS = 4_000_000;

type Op = { kind: 'same' | 'removed' | 'added'; text: string };

function lcsOps(a: string[], b: string[]): Op[] {
	const n = a.length;
	const m = b.length;
	if (n === 0) return b.map((text) => ({ kind: 'added', text }));
	if (m === 0) return a.map((text) => ({ kind: 'removed', text }));
	if (n * m > MAX_CELLS) {
		return [...a.map((text): Op => ({ kind: 'removed', text })), ...b.map((text): Op => ({ kind: 'added', text }))];
	}
	// lengths[i][j] = LCS length of a[i..] and b[j..], stored flat.
	const width = m + 1;
	const lengths = new Uint32Array((n + 1) * width);
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			lengths[i * width + j] = a[i] === b[j]
				? lengths[(i + 1) * width + j + 1] + 1
				: Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
		}
	}
	const ops: Op[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			ops.push({ kind: 'same', text: a[i] });
			i++;
			j++;
		} else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) {
			ops.push({ kind: 'removed', text: a[i++] });
		} else {
			ops.push({ kind: 'added', text: b[j++] });
		}
	}
	while (i < n) ops.push({ kind: 'removed', text: a[i++] });
	while (j < m) ops.push({ kind: 'added', text: b[j++] });
	return ops;
}

/** Diffs two texts line by line into unchanged runs and numbered changes (0, 1, 2, …). */
export function diffParts(before: string, after: string): DiffPart[] {
	const a = before.split('\n');
	const b = after.split('\n');
	// Common lines at both ends are cheap to strip and keep the table small.
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head++;
	let tail = 0;
	while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
	const ops: Op[] = [
		...a.slice(0, head).map((text): Op => ({ kind: 'same', text })),
		...lcsOps(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
		...a.slice(a.length - tail).map((text): Op => ({ kind: 'same', text })),
	];

	const parts: DiffPart[] = [];
	let index = 0;
	for (const op of ops) {
		const last = parts[parts.length - 1];
		if (op.kind === 'same') {
			if (last?.kind === 'same') last.lines.push(op.text);
			else parts.push({ kind: 'same', lines: [op.text] });
			continue;
		}
		let change = last?.kind === 'change' ? last : null;
		// An added line after added lines, or a removed line after added ones, still joins the
		// same change, so "replace these lines with those" stays one decision.
		if (!change) {
			change = { kind: 'change', index: index++, removed: [], added: [] };
			parts.push(change);
		}
		(op.kind === 'removed' ? change.removed : change.added).push(op.text);
	}
	return parts;
}

/** How many separate changes a diff holds. */
export function countChanges(parts: DiffPart[]): number {
	return parts.filter((p) => p.kind === 'change').length;
}

/** Rebuilds the text: accepted changes use the new lines, the others keep the old ones. */
export function applyParts(parts: DiffPart[], accepted: ReadonlySet<number>): string {
	const lines: string[] = [];
	for (const part of parts) {
		if (part.kind === 'same') lines.push(...part.lines);
		else lines.push(...(accepted.has(part.index) ? part.added : part.removed));
	}
	return lines.join('\n');
}

/** A piece of one line, marked when it differs from the line it is compared with. */
export interface WordPiece {
	text: string;
	changed: boolean;
}

/**
 * Word-level comparison of a removed line and the added line that replaced it, so the
 * dialog can highlight just the words that changed. Long lines are marked as a whole.
 */
export function diffWords(before: string, after: string): { removed: WordPiece[]; added: WordPiece[] } {
	const a = before.split(/(\s+)/).filter((t) => t !== '');
	const b = after.split(/(\s+)/).filter((t) => t !== '');
	if (a.length * b.length > 40_000) {
		return { removed: [{ text: before, changed: true }], added: [{ text: after, changed: true }] };
	}
	const removed: WordPiece[] = [];
	const added: WordPiece[] = [];
	const push = (list: WordPiece[], text: string, changed: boolean) => {
		const last = list[list.length - 1];
		if (last && last.changed === changed) last.text += text;
		else list.push({ text, changed });
	};
	for (const op of lcsOps(a, b)) {
		if (op.kind === 'same') {
			push(removed, op.text, false);
			push(added, op.text, false);
		} else {
			// Whitespace on its own isn't worth highlighting.
			push(op.kind === 'removed' ? removed : added, op.text, op.text.trim() !== '');
		}
	}
	return { removed, added };
}
