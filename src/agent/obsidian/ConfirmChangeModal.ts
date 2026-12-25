import { App, ButtonComponent, Modal, Setting } from 'obsidian';
import { ChangeDecision, ChangeRequest, ConfirmChange } from '../tools/vaultTools';
import { DiffPart, countChanges, diffParts, diffWords, WordPiece } from '../tools/lineDiff';

const PREVIEW_LIMIT = 4000;
/** Lines drawn per block, so a huge rewrite can't freeze the dialog. */
const LINE_LIMIT = 300;
/** Unchanged runs longer than this are folded to their first and last lines. */
const FOLD_AFTER = 8;
const FOLD_KEEP = 3;

function clip(text: string): string {
	return text.length > PREVIEW_LIMIT ? `${text.slice(0, PREVIEW_LIMIT)}\n… (${text.length - PREVIEW_LIMIT} more characters)` : text;
}

type Change = Extract<DiffPart, { kind: 'change' }>;

/**
 * Shows one proposed vault change. An edit is shown as a before/after diff; when it is made of
 * several separate changes, each can be accepted or rejected, and Allow applies only the
 * accepted ones. Anything but Allow (Deny, Esc, clicking outside, the timeout) changes nothing.
 */
class ConfirmChangeModal extends Modal {
	private decided = false;
	private readonly parts: DiffPart[] | null;
	private readonly accepted = new Set<number>();
	private readonly hunkEls = new Map<number, HTMLElement>();
	private allowButton: ButtonComponent | null = null;
	private summaryEl: HTMLElement | null = null;

	constructor(app: App, private readonly request: ChangeRequest, private readonly source: string, private readonly resolve: (decision: ChangeDecision) => void) {
		super(app);
		this.parts = request.action === 'edit' && request.lines ? diffParts(request.lines.before, request.lines.after) : null;
		if (this.parts) for (let i = 0; i < countChanges(this.parts); i++) this.accepted.add(i);
	}

	private get changeCount(): number {
		return this.parts ? countChanges(this.parts) : 0;
	}

	onOpen(): void {
		const { contentEl, request } = this;
		contentEl.addClass('local-llm-confirm-change');
		contentEl.setAttr('data-testid', 'confirm-change');
		if (request.lines) this.modalEl.addClass('local-llm-confirm-change-wide');
		this.setTitle(`${this.source} wants to change your vault`);
		contentEl.createEl('p', { cls: 'local-llm-confirm-change-title', text: request.title });

		// Text is set with createEl/text, never innerHTML, so note content can't inject markup.
		const preview = (label: string, text: string) => {
			contentEl.createDiv({ cls: 'local-llm-confirm-change-label', text: label });
			contentEl.createEl('pre', { cls: 'local-llm-confirm-change-preview', text: clip(text) });
		};
		if (request.action === 'create') preview('Content', request.content ?? '');
		if (request.action === 'append') {
			if (request.lines) this.renderAppend(request.lines);
			else preview('Text to add at the end', request.content ?? '');
		}
		if (request.action === 'edit') {
			if (this.parts && request.lines) this.renderEdit(this.parts, request.lines);
			else {
				preview('Replace this', request.before ?? '');
				preview('With this', request.after ?? '');
			}
		}
		if (request.action === 'delete') contentEl.createEl('p', { text: 'The note goes to the trash, so it can be restored.' });

		new Setting(contentEl)
			.addButton((b) => b
				.setButtonText('Deny')
				.then((btn) => btn.buttonEl.setAttr('data-testid', 'confirm-change-deny'))
				.onClick(() => this.finish(false)))
			.addButton((b) => {
				this.allowButton = b;
				b.setButtonText('Allow')
					.setCta()
					.then((btn) => btn.buttonEl.setAttr('data-testid', 'confirm-change-allow'))
					.onClick(() => this.allow());
			});
		this.refresh();
	}

	private renderAppend(lines: NonNullable<ChangeRequest['lines']>): void {
		const { contentEl } = this;
		contentEl.createDiv({ cls: 'local-llm-confirm-change-label', text: 'Text to add at the end' });
		const diff = contentEl.createDiv({ cls: 'local-llm-diff', attr: { 'data-testid': 'confirm-change-diff' } });
		this.contextLines(diff, lines.above);
		const block = diff.createDiv({ cls: 'local-llm-diff-hunk' });
		this.plainLines(block, lines.after.split('\n'), 'added');
	}

	private renderEdit(parts: DiffPart[], lines: NonNullable<ChangeRequest['lines']>): void {
		const { contentEl } = this;
		const count = this.changeCount;
		const head = contentEl.createDiv({ cls: 'local-llm-diff-head' });
		this.summaryEl = head.createSpan({ cls: 'local-llm-confirm-change-label' });
		if (count > 1) {
			const bulk = head.createDiv({ cls: 'local-llm-diff-bulk' });
			bulk.createEl('button', { text: 'Accept all', attr: { 'data-testid': 'confirm-change-accept-all' } })
				.addEventListener('click', () => this.setAll(true));
			bulk.createEl('button', { text: 'Reject all', attr: { 'data-testid': 'confirm-change-reject-all' } })
				.addEventListener('click', () => this.setAll(false));
		}

		const diff = contentEl.createDiv({ cls: 'local-llm-diff', attr: { 'data-testid': 'confirm-change-diff' } });
		this.contextLines(diff, lines.above);
		for (const part of parts) {
			if (part.kind === 'same') this.sameLines(diff, part.lines);
			else this.renderChange(diff, part, count);
		}
		this.contextLines(diff, lines.below);
	}

	private renderChange(parent: HTMLElement, change: Change, count: number): void {
		const hunk = parent.createDiv({ cls: 'local-llm-diff-hunk', attr: { 'data-testid': `confirm-change-hunk-${change.index + 1}` } });
		this.hunkEls.set(change.index, hunk);
		if (count > 1) {
			const bar = hunk.createDiv({ cls: 'local-llm-diff-hunk-bar' });
			bar.createSpan({ cls: 'local-llm-diff-hunk-name', text: `Change ${change.index + 1} of ${count}` });
			const status = bar.createSpan({ cls: 'local-llm-diff-hunk-status' });
			status.setAttr('data-role', 'status');
			const accept = bar.createEl('button', { text: 'Accept', attr: { 'data-testid': `confirm-change-accept-${change.index + 1}` } });
			const reject = bar.createEl('button', { text: 'Reject', attr: { 'data-testid': `confirm-change-reject-${change.index + 1}` } });
			accept.addEventListener('click', () => this.setOne(change.index, true));
			reject.addEventListener('click', () => this.setOne(change.index, false));
		}
		// One removed line replaced by one added line: highlight just the words that changed.
		if (change.removed.length === change.added.length && change.removed.length <= 20) {
			change.removed.forEach((line, i) => {
				const words = diffWords(line, change.added[i]);
				this.wordLine(hunk, words.removed, 'removed');
				this.wordLine(hunk, words.added, 'added');
			});
			return;
		}
		this.plainLines(hunk, change.removed, 'removed');
		this.plainLines(hunk, change.added, 'added');
	}

	private line(parent: HTMLElement, kind: 'removed' | 'added' | 'same'): HTMLElement {
		const row = parent.createDiv({ cls: `local-llm-diff-line is-${kind}` });
		row.createSpan({ cls: 'local-llm-diff-sign', text: kind === 'removed' ? '−' : kind === 'added' ? '+' : '' });
		return row.createSpan({ cls: 'local-llm-diff-text' });
	}

	private wordLine(parent: HTMLElement, pieces: WordPiece[], kind: 'removed' | 'added'): void {
		const text = this.line(parent, kind);
		for (const piece of pieces) text.createSpan({ cls: piece.changed ? 'local-llm-diff-word' : '', text: piece.text });
	}

	private plainLines(parent: HTMLElement, lines: string[], kind: 'removed' | 'added' | 'same'): void {
		for (const l of lines.slice(0, LINE_LIMIT)) this.line(parent, kind).setText(clip(l));
		if (lines.length > LINE_LIMIT) parent.createDiv({ cls: 'local-llm-diff-fold', text: `… ${lines.length - LINE_LIMIT} more lines` });
	}

	private sameLines(parent: HTMLElement, lines: string[]): void {
		if (lines.length <= FOLD_AFTER) {
			this.plainLines(parent, lines, 'same');
			return;
		}
		this.plainLines(parent, lines.slice(0, FOLD_KEEP), 'same');
		parent.createDiv({ cls: 'local-llm-diff-fold', text: `… ${lines.length - 2 * FOLD_KEEP} unchanged lines` });
		this.plainLines(parent, lines.slice(-FOLD_KEEP), 'same');
	}

	private contextLines(parent: HTMLElement, lines: string[]): void {
		if (lines.length > 0) this.plainLines(parent.createDiv({ cls: 'local-llm-diff-context' }), lines, 'same');
	}

	private setOne(index: number, on: boolean): void {
		if (on) this.accepted.add(index);
		else this.accepted.delete(index);
		this.refresh();
	}

	private setAll(on: boolean): void {
		for (let i = 0; i < this.changeCount; i++) this.setOne(i, on);
	}

	/** Brings the change blocks, the summary and the Allow button in line with the choices. */
	private refresh(): void {
		const count = this.changeCount;
		for (const [index, el] of this.hunkEls) {
			const on = this.accepted.has(index);
			el.toggleClass('is-rejected', !on);
			el.querySelector('[data-role="status"]')?.setText(on ? 'Accepted' : 'Rejected');
			const accept = el.querySelector(`[data-testid="confirm-change-accept-${index + 1}"]`);
			const reject = el.querySelector(`[data-testid="confirm-change-reject-${index + 1}"]`);
			accept?.toggleClass('mod-cta', on);
			reject?.toggleClass('mod-warning', !on);
		}
		const picked = this.accepted.size;
		this.summaryEl?.setText(count <= 1 ? 'Before and after' : `${picked} of ${count} changes accepted`);
		if (!this.allowButton) return;
		if (count <= 1 || picked === count) this.allowButton.setButtonText('Allow');
		else this.allowButton.setButtonText(`Allow ${picked} of ${count}`);
		this.allowButton.setDisabled(count > 1 && picked === 0);
	}

	private allow(): void {
		const count = this.changeCount;
		if (count <= 1 || this.accepted.size === count) this.finish(true);
		else if (this.accepted.size > 0) this.finish({ accepted: [...this.accepted].sort((a, b) => a - b) });
	}

	private finish(decision: ChangeDecision): void {
		if (this.decided) return;
		this.decided = true;
		this.resolve(decision);
		this.close();
	}

	onClose(): void {
		// Closing the dialog any other way (Esc, clicking outside) counts as Deny.
		this.finish(false);
		this.contentEl.empty();
	}
}

/** Asks once whether the read-only agent may start changing notes. Anything but "Yes" keeps it read-only. */
class EnableChangesModal extends Modal {
	private decided = false;

	constructor(app: App, private readonly source: string, private readonly wants: string, private readonly resolve: (ok: boolean) => void) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.addClass('local-llm-confirm-change');
		contentEl.setAttr('data-testid', 'enable-changes');
		this.setTitle(`Let ${this.source} change your notes?`);
		contentEl.createEl('p', { text: `${this.source} is read-only right now: it can search and read your notes, but not change them. It is trying to use "${this.wants}".` });
		contentEl.createEl('p', { text: 'Do you want to turn on editing, deleting and moving notes? You will still be asked to approve every change, and you can turn this off again in the settings.' });

		new Setting(contentEl)
			.addButton((b) => b
				.setButtonText('No, keep it read-only')
				.then((btn) => btn.buttonEl.setAttr('data-testid', 'enable-changes-no'))
				.onClick(() => this.finish(false)))
			.addButton((b) => b
				.setButtonText('Yes, turn it on')
				.setCta()
				.then((btn) => btn.buttonEl.setAttr('data-testid', 'enable-changes-yes'))
				.onClick(() => this.finish(true)));
	}

	private finish(ok: boolean): void {
		if (this.decided) return;
		this.decided = true;
		this.resolve(ok);
		this.close();
	}

	onClose(): void {
		// Esc or clicking outside counts as No.
		this.finish(false);
		this.contentEl.empty();
	}
}

/** Shows the "turn on note changes?" question. `wants` names what the agent tried to do. */
export function askToEnableChanges(app: App, source: string, wants: string): Promise<boolean> {
	return new Promise<boolean>((resolve) => new EnableChangesModal(app, source, wants, resolve).open());
}

/**
 * Confirmation for every write tool. Requests are shown one at a time, so
 * concurrent tool calls never stack dialogs.
 * A request nobody answers within the timeout is denied.
 */
export function createModalConfirm(app: App, source: () => string, timeoutMs = 5 * 60 * 1000): ConfirmChange {
	let queue: Promise<unknown> = Promise.resolve();
	return (request) => {
		const run = () => new Promise<ChangeDecision>((resolve) => {
			let settled = false;
			const done = (decision: ChangeDecision) => {
				if (settled) return;
				settled = true;
				window.clearTimeout(timer);
				resolve(decision);
			};
			const modal = new ConfirmChangeModal(app, request, source(), done);
			const timer = window.setTimeout(() => {
				done(false);
				modal.close();
			}, timeoutMs);
			modal.open();
		});
		const next = queue.then(run, run);
		queue = next.catch(() => undefined);
		return next;
	};
}
