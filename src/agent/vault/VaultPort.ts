/**
 * Platform boundary for everything under src/agent/.
 *
 * Code in src/agent/ (except src/agent/obsidian/) must not import 'obsidian'
 * or touch the DOM. It only talks to the vault through this interface, which
 * keeps the agent, tools, MCP server and search testable in plain Node with an
 * in-memory vault. tests/agent/purity.test.ts enforces this.
 */
export interface VaultFileInfo {
	path: string;
	basename: string;
	extension: string;
	mtime: number;
	size: number;
}

export interface VaultPort {
	/** Every file in the vault (all extensions). */
	listFiles(): VaultFileInfo[];
	getFile(path: string): VaultFileInfo | null;
	read(path: string): Promise<string>;
	/** Creates parent folders as needed. Fails if the file exists. */
	create(path: string, content: string): Promise<void>;
	modify(path: string, content: string): Promise<void>;
	/** Moves or renames a file, creating parent folders as needed. */
	rename(from: string, to: string): Promise<void>;
	/** Moves a file to the trash (never a hard delete). */
	trash(path: string): Promise<void>;
	/** The note in the focused editor, if any. */
	getActiveNotePath?(): string | null;
	/** Notes open in editor tabs. */
	getOpenNotePaths?(): string[];
	/**
	 * The text of a note the user opened in Obsidian from outside the vault (see isOutsideVault),
	 * exactly as its active editor tab holds it. Null when no loaded active tab shows that path.
	 * Never reads the disk: the agent can see such a note only while it is active.
	 */
	readOpenOutsideNote?(path: string): string | null;
}

/**
 * Obsidian opens a file from outside the vault (for example one double-clicked in Downloads)
 * under the path "file:" + its absolute path. Such a path is not part of the vault.
 */
export function isOutsideVault(path: string): boolean {
	return /^file:/i.test(path.trim());
}

/** The file name of a note opened from outside the vault, without its folder. */
export function outsideNoteName(path: string): string {
	return path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? path;
}

export const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown']);
export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'tif']);

export function isMarkdown(file: { extension: string }): boolean {
	return MARKDOWN_EXTENSIONS.has(file.extension.toLowerCase());
}

export function isImage(file: { extension: string }): boolean {
	return IMAGE_EXTENSIONS.has(file.extension.toLowerCase());
}

export function isCanvas(file: { extension: string }): boolean {
	return file.extension.toLowerCase() === 'canvas';
}

export function isPdf(file: { extension: string }): boolean {
	return file.extension.toLowerCase() === 'pdf';
}

/** Files the agent reads as text: notes, canvases and PDFs. */
export function isDocument(file: { extension: string }): boolean {
	return isMarkdown(file) || isCanvas(file) || isPdf(file);
}

/**
 * Normalises a model-supplied path to a vault-relative path and rejects
 * anything that tries to leave the vault or touch config folders.
 */
export function normalizeVaultPath(input: string): string {
	if (typeof input !== 'string' || input.trim() === '') {
		throw new Error('A non-empty path is required');
	}
	if (isOutsideVault(input)) throw new Error(`Path must stay inside the vault: ${input}`);
	const parts: string[] = [];
	for (const raw of input.replace(/\\/g, '/').split('/')) {
		const part = raw.trim();
		if (part === '' || part === '.') continue;
		if (part === '..') throw new Error(`Path must stay inside the vault: ${input}`);
		parts.push(part);
	}
	if (parts.length === 0) throw new Error(`Invalid path: ${input}`);
	if (parts.some((part) => part.startsWith('.'))) {
		throw new Error(`Hidden and config folders are off limits: ${input}`);
	}
	const path = parts.join('/');
	// "/file:/x" or "\\file:..." only becomes a "file:" path once leading slashes are dropped.
	if (/^[a-z][a-z0-9+.-]*:/i.test(path)) throw new Error(`Path must stay inside the vault: ${input}`);
	return path;
}

/**
 * A model-supplied note path as a vault path, or null when it is not one (a "file:" path, a path
 * that climbs out of the vault, a hidden folder). Never touches the disk.
 */
export function vaultPathOrNull(input: unknown): string | null {
	if (typeof input !== 'string') return null;
	try {
		return normalizeVaultPath(input);
	} catch {
		return null;
	}
}

/** Adds ".md" when a note path has no extension. */
export function withMarkdownExtension(path: string): string {
	const last = path.split('/').pop() ?? '';
	return last.includes('.') ? path : `${path}.md`;
}
