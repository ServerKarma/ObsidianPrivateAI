import { App, Modal, setIcon } from 'obsidian';
import { PromptTemplate, previewPrompt, templateName } from './promptTemplates';
import type { TemplateStore } from '../services/PromptTemplateStore';

const SAVE_DELAY_MS = 400;

/**
 * A window for managing the "/" prompt templates, opened from settings (Manage templates),
 * from the command palette, or from the "/" menu. A list of templates on the left and an
 * editor for the selected one on the right. Each template is a note in the templates
 * folder; changes are written to it shortly after you stop typing, and when the window closes.
 */
export class PromptTemplatesModal extends Modal {
	private selected: PromptTemplate | null;
	private listEl!: HTMLElement;
	private editorEl!: HTMLElement;
	private unsubscribe: (() => void) | null = null;
	/** Per template: the pending write and its timer. */
	private pending = new Map<PromptTemplate, { timer: number; run: () => Promise<void> }>();
	/** Names being typed, shown in the list until the note is renamed. */
	private drafts = new Map<PromptTemplate, string>();

	constructor(
		app: App,
		private readonly store: TemplateStore,
		private readonly onClosed?: () => void,
	) {
		super(app);
		this.selected = store.list[0] ?? null;
	}

	onOpen(): void {
		this.modalEl.addClass('local-llm-templates-modal');
		this.titleEl.setText('Prompt templates');
		const { contentEl } = this;
		contentEl.empty();
		const intro = contentEl.createEl('p', { cls: 'local-llm-templates-intro' });
		intro.createEl('span', { text: 'Type / in the chat box to pick one of these. Each template is a note in ' });
		intro.createEl('code', { cls: 'local-llm-templates-folder', text: this.store.location });
		intro.createEl('span', { text: ' in your vault, so you can also edit it like any other note.' });
		const body = contentEl.createEl('div', { cls: 'local-llm-templates-body' });
		const side = body.createEl('div', { cls: 'local-llm-templates-side' });
		this.listEl = side.createEl('div', { cls: 'local-llm-templates-list', attr: { role: 'listbox', 'aria-label': 'Templates' } });
		const addButton = side.createEl('button', { cls: 'local-llm-templates-add', text: 'New template' });
		addButton.addEventListener('click', () => this.add());
		this.editorEl = body.createEl('div', { cls: 'local-llm-templates-editor' });
		this.unsubscribe = this.store.onChange(() => {
			// Notes changed outside the window (or a write finished): refresh the list, and the
			// editor too if its template went away.
			if (this.selected && !this.store.list.includes(this.selected)) {
				this.selected = this.store.list[0] ?? null;
				this.render();
			} else {
				this.renderList();
			}
		});
		this.render();
	}

	onClose(): void {
		this.unsubscribe?.();
		void this.flush().then(() => {
			// A template never given a name has no note; drop it.
			for (const t of [...this.store.list]) if (!t.path && !t.name.trim()) void this.store.remove(t);
			this.onClosed?.();
		});
		this.contentEl.empty();
	}

	/** Writes every pending change now. */
	async flush(): Promise<void> {
		const runs = [...this.pending.values()];
		for (const { timer } of runs) window.clearTimeout(timer);
		this.pending.clear();
		for (const { run } of runs) await run();
	}

	private schedule(template: PromptTemplate, run: () => Promise<void>): void {
		const old = this.pending.get(template);
		if (old) window.clearTimeout(old.timer);
		const timer = window.setTimeout(() => {
			this.pending.delete(template);
			void run();
		}, SAVE_DELAY_MS);
		this.pending.set(template, { timer, run });
	}

	private add(): void {
		const template: PromptTemplate = { name: '', prompt: '' };
		this.store.list.push(template);
		this.selected = template;
		this.render();
		this.editorEl.querySelector<HTMLInputElement>('.local-llm-templates-name')?.focus();
	}

	private async remove(template: PromptTemplate): Promise<void> {
		const pending = this.pending.get(template);
		if (pending) window.clearTimeout(pending.timer);
		this.pending.delete(template);
		const index = this.store.list.indexOf(template);
		await this.store.remove(template);
		this.selected = this.store.list[Math.min(index, this.store.list.length - 1)] ?? null;
		this.render();
	}

	private render(): void {
		this.renderList();
		this.renderEditor();
	}

	private renderList(): void {
		this.listEl.empty();
		const templates = this.store.list;
		if (templates.length === 0) {
			this.listEl.createEl('div', { cls: 'local-llm-templates-empty', text: 'No templates yet.' });
			return;
		}
		for (const template of templates) {
			const isSelected = template === this.selected;
			const item = this.listEl.createEl('div', {
				cls: 'local-llm-templates-item' + (isSelected ? ' is-selected' : ''),
				attr: { role: 'option', 'aria-selected': String(isSelected), tabindex: '0' },
			});
			const name = this.drafts.get(template) ?? template.name;
			item.createEl('div', { cls: 'local-llm-templates-item-name', text: name ? `/${name}` : 'Untitled' });
			item.createEl('div', {
				cls: 'local-llm-templates-item-preview',
				text: template.description || previewPrompt(template.prompt, 48) || 'No text yet',
			});
			const pick = () => {
				this.selected = template;
				this.render();
			};
			item.addEventListener('click', pick);
			item.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					pick();
				}
			});
		}
	}

	private renderEditor(): void {
		this.editorEl.empty();
		const template = this.selected;
		if (!template) {
			this.editorEl.createEl('div', {
				cls: 'local-llm-templates-placeholder',
				text: 'Click New template to save a prompt you use often, such as "Summarize this note in five bullet points."',
			});
			return;
		}

		this.editorEl.createEl('label', { cls: 'local-llm-templates-label', text: 'Name', attr: { for: 'local-llm-template-name' } });
		const nameRow = this.editorEl.createEl('div', { cls: 'local-llm-templates-name-row' });
		nameRow.createEl('span', { cls: 'local-llm-templates-slash', text: '/' });
		const nameInput = nameRow.createEl('input', {
			cls: 'local-llm-templates-name',
			attr: { id: 'local-llm-template-name', type: 'text', placeholder: 'summarize', spellcheck: 'false' },
		});
		nameInput.value = template.name;
		const status = this.editorEl.createEl('div', { cls: 'local-llm-templates-warning' });
		if (!template.name) status.setText('Give it a name to save it.');

		const save = async () => {
			// Use what is in the boxes now: the name only changes once its note can be renamed.
			const wanted = templateName(nameInput.value);
			const before = template.name;
			template.name = wanted;
			template.prompt = promptInput.value;
			const error = wanted ? await this.store.save(template) : null;
			this.drafts.delete(template);
			if (error) template.name = before;
			if (this.selected === template) status.setText(error ?? (wanted ? '' : 'Give it a name to save it.'));
			this.renderList();
		};

		nameInput.addEventListener('input', () => {
			// Names are typed after "/" and used as the note's file name, so no spaces or slashes.
			const clean = templateName(nameInput.value);
			if (clean !== nameInput.value) {
				const pos = Math.min(nameInput.selectionStart ?? clean.length, clean.length);
				nameInput.value = clean;
				nameInput.setSelectionRange(pos, pos);
			}
			const dup = clean && this.store.list.some((t) => t !== template && t.name.toLowerCase() === clean.toLowerCase());
			status.setText(dup ? `Another template is already called /${clean}.` : '');
			this.drafts.set(template, clean);
			this.renderList();
			this.schedule(template, save);
		});

		this.editorEl.createEl('label', { cls: 'local-llm-templates-label', text: 'Prompt', attr: { for: 'local-llm-template-prompt' } });
		const promptInput = this.editorEl.createEl('textarea', {
			cls: 'local-llm-templates-prompt',
			attr: { id: 'local-llm-template-prompt', rows: '8', placeholder: 'Summarize this note in five bullet points.' },
		});
		promptInput.value = template.prompt;
		promptInput.addEventListener('input', () => {
			template.prompt = promptInput.value;
			this.renderList();
			this.schedule(template, save);
		});

		const footer = this.editorEl.createEl('div', { cls: 'local-llm-templates-footer' });
		footer.createEl('span', { cls: 'local-llm-templates-saved', text: 'Saved as you type.' });
		const buttons = footer.createEl('div', { cls: 'local-llm-templates-buttons' });
		if (this.store.open) {
			const openButton = buttons.createEl('button', { cls: 'local-llm-templates-open', text: 'Open as note' });
			openButton.addEventListener('click', async () => {
				await this.flush();
				if (!template.path) return;
				this.close();
				await this.store.open?.(template);
			});
		}
		const del = buttons.createEl('button', { cls: 'mod-warning local-llm-templates-delete', attr: { 'aria-label': 'Delete template' } });
		setIcon(del.createEl('span'), 'trash');
		del.createEl('span', { text: 'Delete' });
		del.addEventListener('click', () => void this.remove(template));
	}
}
