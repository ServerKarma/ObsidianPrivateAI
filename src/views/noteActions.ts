import { vaultPathOrNull } from '../agent/vault/VaultPort';

/**
 * "Ask about this note" actions: right-click and command palette entries that open the chat
 * with a question already about one note, or about the text selected in it.
 */

export type NoteActionId = 'summarize' | 'related' | 'tasks';

export interface NoteAction {
	id: NoteActionId;
	icon: string;
	/** Menu and command text when it applies to the whole note. */
	noteTitle: string;
	/** Menu text when it applies to the selected text. */
	selectionTitle: string;
	/** Command palette name: the command works on the selection when there is one, else the note. */
	commandName: string;
}

export const NOTE_ACTIONS: readonly NoteAction[] = [
	{
		id: 'summarize',
		icon: 'sparkles',
		noteTitle: 'Summarize this note',
		selectionTitle: 'Summarize selection',
		commandName: 'Summarize this note or selection',
	},
	{
		id: 'related',
		icon: 'link',
		noteTitle: 'Find related notes',
		selectionTitle: 'Find notes related to selection',
		commandName: 'Find notes related to this note or selection',
	},
	{
		id: 'tasks',
		icon: 'list-checks',
		noteTitle: 'Turn this note into tasks',
		selectionTitle: 'Turn selection into tasks',
		commandName: 'Turn this note or selection into tasks',
	},
];

/** Longest selection put into the question; the rest is left out so it fits small contexts. */
export const MAX_SELECTION_CHARS = 12000;

export interface NoteTarget {
	/** The note's path as Obsidian gives it (a vault path, or "file:..." for a note outside the vault). */
	path: string;
	/** The note's name without ".md". */
	basename: string;
	/** Selected text, when the action is about a selection. */
	selection?: string;
}

/** How the question names the note: its vault path, or its name when it is open from outside the vault. */
function noteReference(target: NoteTarget): string {
	const vaultPath = vaultPathOrNull(target.path);
	if (vaultPath) return `the note "${vaultPath}"`;
	return `the note "${target.basename}" (open in Obsidian, from outside the vault)`;
}

/** Puts selected text in a fence the text itself cannot close, cutting it to MAX_SELECTION_CHARS. */
function quoteSelection(selection: string): string {
	let text = selection.trim();
	let cut = '';
	if (text.length > MAX_SELECTION_CHARS) {
		text = text.slice(0, MAX_SELECTION_CHARS);
		cut = `\n\n(The selection was longer; only its first ${MAX_SELECTION_CHARS.toLocaleString('en-US')} characters are above.)`;
	}
	const longestRun = Math.max(2, ...Array.from(text.matchAll(/`+/g), m => m[0].length));
	const fence = '`'.repeat(longestRun + 1);
	return `${fence}text\n${text}\n${fence}${cut}`;
}

/** The question an action sends to the chat. */
export function buildNoteActionPrompt(actionId: NoteActionId, target: NoteTarget): string {
	const note = noteReference(target);
	const selection = target.selection?.trim();
	if (selection) {
		const quoted = quoteSelection(selection);
		switch (actionId) {
			case 'summarize':
				return `Summarize this text from ${note}:\n\n${quoted}`;
			case 'related':
				return `Find notes in my vault related to this text from ${note}. Search the vault, then list the most related notes as links, with one line each on how they relate:\n\n${quoted}`;
			case 'tasks':
				return `Turn this text from ${note} into a list of tasks, as Markdown checkboxes ("- [ ] ..."). Put them in your answer and don't change any notes:\n\n${quoted}`;
		}
	}
	switch (actionId) {
		case 'summarize':
			return `Summarize ${note}. Read it first.`;
		case 'related':
			return `Find notes in my vault related to ${note}. Read it, search the vault, then list the most related notes as links, with one line each on how they relate.`;
		case 'tasks':
			return `Turn ${note} into a list of tasks, as Markdown checkboxes ("- [ ] ..."). Read it first. Put the tasks in your answer and don't change any notes.`;
	}
}
