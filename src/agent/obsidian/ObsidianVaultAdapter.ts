import { App, MarkdownView, TFile, normalizePath } from 'obsidian';
import { VaultFileInfo, VaultPort, isOutsideVault, vaultPathOrNull } from '../vault/VaultPort';

function info(file: TFile): VaultFileInfo {
	return { path: file.path, basename: file.basename, extension: file.extension, mtime: file.stat.mtime, size: file.stat.size };
}

/** VaultPort over the real Obsidian vault. The only agent file that imports 'obsidian'. */
export class ObsidianVaultAdapter implements VaultPort {
	constructor(private readonly app: App) {}

	/**
	 * A file inside the vault, or null. Obsidian's getFileByPath also resolves "file:" paths to any
	 * file on disk; the agent must never reach those, so they are refused here.
	 */
	private vaultFile(path: string): TFile | null {
		// Checked after normalizePath too: it drops leading slashes, so "/file:/x" becomes "file:/x".
		if (isOutsideVault(path)) return null;
		const normalized = normalizePath(path);
		if (vaultPathOrNull(path) !== normalized) return null;
		const file = this.app.vault.getFileByPath(normalized);
		return file?.path === normalized ? file : null;
	}

	private fileAt(path: string): TFile {
		const file = this.vaultFile(path);
		if (!file) throw new Error(`File not found: ${path}`);
		return file;
	}

	private async ensureFolder(path: string): Promise<void> {
		const slash = path.lastIndexOf('/');
		if (slash <= 0) return;
		const folder = path.slice(0, slash);
		if (!this.app.vault.getAbstractFileByPath(folder)) {
			await this.app.vault.createFolder(folder);
		}
	}

	listFiles(): VaultFileInfo[] {
		return this.app.vault.getFiles()
			.filter((file) => vaultPathOrNull(file.path) === file.path)
			.map(info);
	}

	getFile(path: string): VaultFileInfo | null {
		const file = this.vaultFile(path);
		return file ? info(file) : null;
	}

	read(path: string): Promise<string> {
		return this.app.vault.cachedRead(this.fileAt(path));
	}

	async create(path: string, content: string): Promise<void> {
		const p = normalizePath(path);
		if (vaultPathOrNull(path) !== p) throw new Error(`Path must stay inside the vault: ${path}`);
		await this.ensureFolder(p);
		await this.app.vault.create(p, content);
	}

	async modify(path: string, content: string): Promise<void> {
		await this.app.vault.modify(this.fileAt(path), content);
	}

	async rename(from: string, to: string): Promise<void> {
		const target = normalizePath(to);
		if (vaultPathOrNull(to) !== target) throw new Error(`Path must stay inside the vault: ${to}`);
		await this.ensureFolder(target);
		// fileManager (not vault) so Obsidian rewrites links to the note.
		await this.app.fileManager.renameFile(this.fileAt(from), target);
	}

	async trash(path: string): Promise<void> {
		// Honours the user's "deleted files" preference (system or .trash).
		await this.app.fileManager.trashFile(this.fileAt(path));
	}

	private activeMarkdownView(): MarkdownView | null {
		const focused = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (focused?.file) return focused;
		// While the user types in the chat pane, the chat has focus. The note they are looking at is
		// the most recently used leaf in the main editor area.
		const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
		return leaf?.view instanceof MarkdownView ? leaf.view : null;
	}

	getActiveNotePath(): string | null {
		return this.activeMarkdownView()?.file?.path ?? null;
	}

	getOpenNotePaths(): string[] {
		const paths = new Set<string>();
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const file = leaf.view instanceof MarkdownView ? leaf.view.file : null;
			if (file) paths.add(file.path);
		}
		return [...paths];
	}

	readOpenOutsideNote(path: string): string | null {
		// Recheck at the read boundary in case focus changed after tool resolution.
		// Read this view rather than the first tab with the same path: two editor tabs
		// can hold different unsaved text for the same outside file.
		const view = this.activeMarkdownView();
		return isOutsideVault(path) && view?.file?.path === path ? view.getViewData() : null;
	}
}
