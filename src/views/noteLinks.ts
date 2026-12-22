import { normalizePath } from 'obsidian';
import type { App, PaneType, TFile } from 'obsidian';
import { vaultPathOrNull } from '../agent/vault/VaultPort';

/**
 * Note links in chat answers. MarkdownRenderer draws [[wikilinks]] and [text](note.md) as
 * `a.internal-link`, but only Obsidian's own note views open them on click: in a custom view
 * like the chat pane a click does nothing unless the view handles it.
 */

/** The internal link a click landed on, if any. */
export function internalLinkFromEvent(event: MouseEvent): HTMLAnchorElement | null {
	const target = event.target;
	if (!(target instanceof Element)) return null;
	return target.closest<HTMLAnchorElement>('a.internal-link');
}

/** The link's target as written: data-href (wikilinks), else href (Markdown links), URL-decoded. */
export function linkTextOf(link: HTMLAnchorElement): string | null {
	const raw = link.getAttribute('data-href') ?? link.getAttribute('href');
	if (!raw) return null;
	try {
		return decodeURIComponent(raw).trim() || null;
	} catch {
		return raw.trim() || null;
	}
}

/**
 * Finds the note a link points to. Never creates one: a link to a note that does not exist
 * (a model can name a path that isn't there) returns null rather than making an empty note,
 * since vault changes need the user's confirmation.
 */
export function resolveNoteLink(app: App, linkText: string): TFile | null {
	const hash = linkText.indexOf('#');
	const linkPath = (hash === -1 ? linkText : linkText.slice(0, hash)).trim();
	const vaultPath = vaultPathOrNull(linkPath);
	if (!vaultPath) return null;
	const file = app.metadataCache.getFirstLinkpathDest(vaultPath, '')
		?? app.vault.getFileByPath(normalizePath(vaultPath));
	// Obsidian's vault lookup can resolve file: paths outside the vault. Check both
	// the model-supplied link and the resolved file before opening either one.
	return file && vaultPathOrNull(file.path) === file.path ? file : null;
}

/**
 * Opens the note a link points to. The chat usually sits in a sidebar, so it opens in a new
 * tab like the "Read N notes" list does; Ctrl/Cmd-click and the other modifiers still pick a
 * split or window. Returns false when the note was not found.
 */
export async function openNoteLink(app: App, linkText: string, paneType: PaneType | boolean): Promise<boolean> {
	const file = resolveNoteLink(app, linkText);
	if (!file) return false;
	const hash = linkText.indexOf('#');
	const subpath = hash === -1 ? '' : linkText.slice(hash);
	await app.workspace.openLinkText(file.path + subpath, '', paneType || 'tab');
	return true;
}
