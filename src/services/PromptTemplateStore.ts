import { App, EventRef, TAbstractFile, TFile, normalizePath } from 'obsidian';
import {
	PromptTemplate,
	isTemplatePath,
	parseTemplateNote,
	templatesFolder,
	writeTemplateBody,
} from '../views/promptTemplates';

/** What the templates window needs from wherever templates are kept. */
export interface TemplateStore {
	/** The live list, sorted by name. Template objects keep their identity across reloads. */
	readonly list: PromptTemplate[];
	/** Where templates are kept, for display. */
	readonly location: string;
	/** Writes a template: creates, renames or updates its note. Returns an error message, or null. */
	save(template: PromptTemplate): Promise<string | null>;
	/** Moves a template's note to the trash and drops it from the list. */
	remove(template: PromptTemplate): Promise<void>;
	/** Opens a template's note in the editor. */
	open?(template: PromptTemplate): Promise<void>;
	/** Called after the list changes because notes changed; returns an unsubscribe function. */
	onChange(listener: () => void): () => void;
}

/**
 * Prompt templates kept as Markdown notes in a vault folder (settings: promptTemplatesFolder),
 * one note per template: the file name is the "/" name and the body is the prompt. The notes
 * can be edited in Obsidian like any other note; the list follows vault changes.
 * Everything stays in the vault on this device.
 */
export class PromptTemplateStore implements TemplateStore {
	readonly list: PromptTemplate[] = [];
	private listeners = new Set<() => void>();
	private reloadTimer: number | null = null;

	constructor(
		private readonly app: App,
		private readonly folderSetting: () => string | undefined,
	) {}

	get folder(): string {
		return templatesFolder(this.folderSetting());
	}

	get location(): string {
		return `${this.folder}/`;
	}

	/** Vault event handlers to register on the plugin, so the list follows edits made in Obsidian. */
	watch(register: (ref: EventRef) => void): void {
		const touch = (file: TAbstractFile, oldPath?: string) => {
			if (isTemplatePath(file.path, this.folder) || (oldPath && isTemplatePath(oldPath, this.folder))) this.scheduleReload();
		};
		register(this.app.vault.on('create', (f) => touch(f)));
		register(this.app.vault.on('modify', (f) => touch(f)));
		register(this.app.vault.on('delete', (f) => touch(f)));
		register(this.app.vault.on('rename', (f, oldPath) => touch(f, oldPath)));
	}

	private scheduleReload(): void {
		if (this.reloadTimer !== null) window.clearTimeout(this.reloadTimer);
		this.reloadTimer = window.setTimeout(() => {
			this.reloadTimer = null;
			void this.load();
		}, 150);
	}

	/** Resolve only a template note from the configured vault folder. */
	private templateFile(path: string | undefined): TFile | null {
		if (!path || !isTemplatePath(path, this.folder)) return null;
		const file = this.app.vault.getFileByPath(path);
		return file instanceof TFile && file.path === path && isTemplatePath(file.path, this.folder) ? file : null;
	}

	/** Reads every template note. Objects already in the list are updated in place. */
	async load(): Promise<void> {
		const folder = this.folder;
		const files = this.app.vault.getMarkdownFiles()
			.filter((f) => isTemplatePath(f.path, folder))
			.sort((a, b) => a.basename.localeCompare(b.basename));
		const next: PromptTemplate[] = [];
		for (const file of files) {
			const fresh = parseTemplateNote(file.basename, await this.app.vault.cachedRead(file), file.path);
			const known = this.list.find((t) => t.path === file.path);
			if (known) {
				known.name = fresh.name;
				known.prompt = fresh.prompt;
				known.description = fresh.description;
				next.push(known);
			} else {
				next.push(fresh);
			}
		}
		// Keep unsaved templates (no note yet), such as one being named in the window.
		for (const t of this.list) if (!t.path) next.push(t);
		this.list.splice(0, this.list.length, ...next);
		for (const listener of this.listeners) listener();
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	async save(template: PromptTemplate): Promise<string | null> {
		if (!this.list.includes(template)) this.list.push(template);
		const name = template.name.trim();
		if (!name) return null; // Saved once it has a name.
		if (name === '.' || name === '..' || /[\\/]/.test(name)) return 'Template names cannot contain a path.';
		const target = normalizePath(`${this.folder}/${name}.md`);
		const vault = this.app.vault;
		let file = this.templateFile(template.path);

		if (!file || file.path !== target) {
			const taken = vault.getAbstractFileByPath(target);
			if (taken && taken !== file) return `A note called ${name}.md is already in ${this.folder}.`;
		}
		if (!file) {
			await this.ensureFolder();
			file = await vault.create(target, writeTemplateBody('', template.prompt));
			template.path = file.path;
			return null;
		}
		if (file.path !== target) {
			await this.app.fileManager.renameFile(file, target);
			template.path = target;
		}
		await vault.process(file, (content) => writeTemplateBody(content, template.prompt));
		return null;
	}

	async remove(template: PromptTemplate): Promise<void> {
		const index = this.list.indexOf(template);
		if (index >= 0) this.list.splice(index, 1);
		const file = this.templateFile(template.path);
		if (file) await this.app.fileManager.trashFile(file);
	}

	async open(template: PromptTemplate): Promise<void> {
		const file = this.templateFile(template.path);
		if (file instanceof TFile) await this.app.workspace.getLeaf('tab').openFile(file);
	}

	/** Drops templates that were never saved (no name), e.g. when the window closes. */
	dropUnsaved(): void {
		for (let i = this.list.length - 1; i >= 0; i--) if (!this.list[i].path) this.list.splice(i, 1);
	}

	private async ensureFolder(): Promise<void> {
		const parts = this.folder.split('/');
		for (let i = 1; i <= parts.length; i++) {
			const path = parts.slice(0, i).join('/');
			if (!this.app.vault.getAbstractFileByPath(path)) await this.app.vault.createFolder(path);
		}
	}
}
