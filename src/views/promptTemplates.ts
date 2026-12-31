/**
 * A saved prompt the user can drop into the chat box by typing "/". Each one is a Markdown
 * note in the templates folder of the vault (settings: promptTemplatesFolder): the file name
 * is the name, the body is the prompt, and optional frontmatter can hold a description.
 */
export interface PromptTemplate {
	/** Short name shown in the "/" menu and typed after the slash, e.g. "summarize". */
	name: string;
	/** The text that replaces what was typed. */
	prompt: string;
	/** Optional one-liner from the note's frontmatter, shown in the menu instead of the prompt. */
	description?: string;
	/** The note's vault path, once it has been saved. */
	path?: string;
}

export const DEFAULT_TEMPLATES_FOLDER = 'Prompts';

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Splits a note into its frontmatter block (with the --- lines, or "") and its body. */
export function splitFrontmatter(content: string): { frontmatter: string; body: string } {
	const m = FRONTMATTER.exec(content);
	if (!m) return { frontmatter: '', body: content };
	return { frontmatter: m[0], body: content.slice(m[0].length) };
}

/** A template from a note: the file's base name and its body, plus a description from frontmatter. */
export function parseTemplateNote(basename: string, content: string, path?: string): PromptTemplate {
	const { frontmatter, body } = splitFrontmatter(content);
	const template: PromptTemplate = { name: basename, prompt: body.replace(/^(\r?\n)+/, '').replace(/\s+$/, ''), path };
	const desc = /^description:[ \t]*(.*)$/m.exec(frontmatter)?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2');
	if (desc) template.description = desc;
	return template;
}

/** A note's content with its body replaced by the prompt, keeping any frontmatter. */
export function writeTemplateBody(existing: string, prompt: string): string {
	const { frontmatter } = splitFrontmatter(existing);
	const body = prompt.endsWith('\n') ? prompt : prompt + '\n';
	return frontmatter ? `${frontmatter}\n${body}` : body;
}

function cleanFolder(setting: string): string {
	return setting.trim().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
}

/** Whether a setting can name a folder inside the vault. Empty uses the default. */
export function isSafeTemplatesFolder(setting: unknown): setting is string {
	if (typeof setting !== 'string') return false;
	const clean = cleanFolder(setting);
	// Obsidian can treat file: paths as files outside the vault.
	return !/^[a-z][a-z0-9+.-]*:/i.test(clean) &&
		!clean.split('/').some((part) => part === '.' || part === '..');
}

/** The templates folder as a clean vault path; empty falls back to the default. */
export function templatesFolder(setting: string | undefined): string {
	if (!isSafeTemplatesFolder(setting)) return DEFAULT_TEMPLATES_FOLDER;
	return cleanFolder(setting) || DEFAULT_TEMPLATES_FOLDER;
}

/** Whether a vault path is a template note: a .md file anywhere under the folder. */
export function isTemplatePath(path: string, folder: string): boolean {
	return !path.includes('\\') && !path.split('/').some((part) => part === '.' || part === '..') &&
		path.toLowerCase().startsWith(folder.toLowerCase() + '/') && path.toLowerCase().endsWith('.md');
}

/**
 * The text after a leading "/" while the user is still typing a template name, or null
 * when the "/" menu should be closed: the box must start with "/" and hold no space or
 * line break yet, so "/summarize" opens the menu but "/summarize this" does not.
 */
export function slashQuery(input: string): string | null {
	const m = /^\/([^\s]*)$/.exec(input);
	return m ? m[1] : null;
}

/**
 * A template name as typed after "/" and used as the note's file name: no spaces (runs of
 * whitespace become "-") and none of the characters file names can't hold.
 */
export function templateName(value: string): string {
	return value.replace(/[\\/:*?"<>|#^[\]]/g, '').replace(/^\s+/, '').replace(/\s+/g, '-').replace(/^\.+/, '');
}

/** Templates with a usable name and prompt, trimmed. */
export function cleanTemplates(templates: readonly PromptTemplate[] | undefined): PromptTemplate[] {
	return (templates ?? [])
		.filter((t) => t && typeof t.name === 'string' && typeof t.prompt === 'string')
		.map((t) => ({ ...t, name: t.name.trim() }))
		.filter((t) => t.name.length > 0 && t.prompt.trim().length > 0);
}

/**
 * Templates for the "/" menu, best first: names that start with the query, then names
 * that contain it, then (from three letters on, to keep short queries tidy) templates
 * whose prompt contains it. Case-insensitive.
 */
export function matchTemplates(query: string, templates: readonly PromptTemplate[] | undefined): PromptTemplate[] {
	const q = query.toLowerCase();
	const all = cleanTemplates(templates);
	if (!q) return all;
	const starts: PromptTemplate[] = [];
	const contains: PromptTemplate[] = [];
	const inPrompt: PromptTemplate[] = [];
	for (const t of all) {
		const name = t.name.toLowerCase();
		if (name.startsWith(q)) starts.push(t);
		else if (name.includes(q)) contains.push(t);
		else if (q.length >= 3 && t.prompt.toLowerCase().includes(q)) inPrompt.push(t);
	}
	return [...starts, ...contains, ...inPrompt];
}

/** One line of a template's prompt for the menu, cut to fit. */
export function previewPrompt(prompt: string, max = 80): string {
	const oneLine = prompt.replace(/\s+/g, ' ').trim();
	return oneLine.length > max ? oneLine.slice(0, max - 1) + '…' : oneLine;
}
