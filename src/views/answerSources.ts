import { setIcon } from 'obsidian';
import type { App } from 'obsidian';
import { linkTextOf, resolveNoteLink } from './noteLinks';
import { vaultPathOrNull } from '../agent/vault/VaultPort';

/**
 * The "Sources" row under a chat answer: the notes the answer drew on, as links. That is
 * every note the agent read for it, then every note the answer links to in its text (a model
 * often names a note it only saw in search results). Clicking one opens it through the chat
 * view's note-link handling (noteLinks.ts), so the source chips behave like links in the text.
 */

export interface AnswerSource {
	title: string;
	path: string;
}

/** How many sources show before the rest fold behind "+N more". */
export const SOURCES_SHOWN = 5;

/** Notes the rendered answer links to that exist in the vault, in the order they appear. */
export function citedNotes(app: App, responseEl: HTMLElement): AnswerSource[] {
	const cited: AnswerSource[] = [];
	for (const link of Array.from(responseEl.querySelectorAll<HTMLAnchorElement>('a.internal-link'))) {
		const linkText = linkTextOf(link);
		const file = linkText ? resolveNoteLink(app, linkText) : null;
		if (file) cited.push({ title: file.basename, path: file.path });
	}
	return cited;
}

/** Notes behind citation links taken out of an answer (citationLinks.ts) that exist in the vault. */
export function citationSources(app: App, linkTexts: string[]): AnswerSource[] {
	const notes: AnswerSource[] = [];
	for (const linkText of linkTexts) {
		const file = resolveNoteLink(app, linkText);
		if (file) notes.push({ title: file.basename, path: file.path });
	}
	return notes;
}

/** Notes read first, in reading order, then cited ones; each note once. */
export function answerSources(read: AnswerSource[] | undefined, cited: AnswerSource[]): AnswerSource[] {
	const seen = new Set<string>();
	return [...(read ?? []), ...cited].filter((note) => {
		if (seen.has(note.path)) return false;
		seen.add(note.path);
		return true;
	});
}

/**
 * Draws the row. A note that was moved or deleted since (a reopened chat can be old) shows
 * greyed out and does nothing on click. Returns null when there is nothing to show.
 */
export function renderAnswerSources(parent: HTMLElement, app: App, sources: AnswerSource[]): HTMLElement | null {
	if (sources.length === 0) return null;
	const row = parent.createDiv({ cls: 'local-llm-sources' });
	row.createSpan({ cls: 'local-llm-sources-label', text: 'Sources' });
	const list = row.createDiv({ cls: 'local-llm-sources-list' });

	sources.forEach((note, index) => {
		const path = vaultPathOrNull(note.path);
		const file = path ? app.vault.getFileByPath(path) : null;
		const exists = !!file && file.path === path;
		const chip = exists
			? list.createEl('a', {
				cls: 'internal-link local-llm-source',
				attr: { href: note.path, 'data-href': note.path, 'aria-label': note.path },
			})
			: list.createSpan({
				cls: 'local-llm-source local-llm-source-missing',
				attr: { 'aria-label': `Moved or deleted: ${note.path}` },
			});
		if (index >= SOURCES_SHOWN) chip.addClass('local-llm-source-hidden');
		setIcon(chip.createSpan({ cls: 'local-llm-source-icon' }), 'file-text');
		chip.createSpan({ cls: 'local-llm-source-title', text: note.title });
	});

	const hidden = sources.length - SOURCES_SHOWN;
	if (hidden > 0) {
		const more = list.createEl('button', {
			cls: 'local-llm-sources-more',
			text: `+${hidden} more`,
			attr: { type: 'button', 'aria-label': `Show ${hidden} more source${hidden > 1 ? 's' : ''}` },
		});
		more.addEventListener('click', () => {
			for (const chip of Array.from(list.querySelectorAll('.local-llm-source-hidden'))) {
				chip.removeClass('local-llm-source-hidden');
			}
			more.remove();
		});
	}
	return row;
}
