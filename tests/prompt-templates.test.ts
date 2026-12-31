import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanTemplates, isSafeTemplatesFolder, isTemplatePath, matchTemplates, parseTemplateNote, previewPrompt, slashQuery, templateName,
  templatesFolder, writeTemplateBody, type PromptTemplate,
} from '../src/views/promptTemplates';
import type { TemplateStore } from '../src/services/PromptTemplateStore';
import { PromptTemplateStore } from '../src/services/PromptTemplateStore';
import { PromptTemplatePicker } from '../src/views/PromptTemplatePicker';
import { TFile } from 'obsidian';

const TEMPLATES = [
  { name: 'summarize', prompt: 'Summarize the active note in five bullet points.' },
  { name: 'todo', prompt: 'List every open task in my notes.' },
  { name: 'translate-es', prompt: 'Translate this note to Spanish.' },
  { name: '', prompt: 'nameless' },
  { name: 'empty', prompt: '   ' },
];

describe('prompt template matching', () => {
  it('opens only for a leading slash with no space yet', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/sum')).toBe('sum');
    expect(slashQuery('/sum this')).toBeNull();
    expect(slashQuery('hello /sum')).toBeNull();
    expect(slashQuery('')).toBeNull();
  });

  it('drops unusable templates and ranks prefix, then substring, then prompt matches', () => {
    expect(cleanTemplates(TEMPLATES).map((t) => t.name)).toEqual(['summarize', 'todo', 'translate-es']);
    expect(matchTemplates('', TEMPLATES).map((t) => t.name)).toEqual(['summarize', 'todo', 'translate-es']);
    expect(matchTemplates('T', TEMPLATES).map((t) => t.name)).toEqual(['todo', 'translate-es']);
    expect(matchTemplates('es', TEMPLATES).map((t) => t.name)).toEqual(['translate-es']);
    expect(matchTemplates('spanish', TEMPLATES).map((t) => t.name)).toEqual(['translate-es']);
    expect(matchTemplates('x', undefined)).toEqual([]);
  });

  it('previews one shortened line', () => {
    expect(previewPrompt('a\n  b', 80)).toBe('a b');
    expect(previewPrompt('x'.repeat(100), 10)).toBe('xxxxxxxxx…');
  });
});

describe('PromptTemplatePicker', () => {
  function setup(templates = TEMPLATES) {
    const container = document.createElement('div');
    const input = container.createEl('textarea') as HTMLTextAreaElement;
    const sent: string[] = [];
    const picker = new PromptTemplatePicker(input, container, () => templates);
    // The chat's own Enter-to-send listener, added after the picker like in ChatView.
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) sent.push(input.value);
    });
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    const key = (k: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, cancelable: true }));
    const menu = () => container.querySelector('.local-llm-template-menu') as HTMLElement;
    return { input, picker, sent, type, key, menu };
  }

  it('lists templates on "/" and narrows as you type', () => {
    const { picker, type, menu } = setup();
    type('/');
    expect(picker.listedNames).toEqual(['summarize', 'todo', 'translate-es']);
    expect(menu().classList.contains('local-llm-template-menu-visible')).toBe(true);
    type('/to');
    expect(picker.listedNames).toEqual(['todo']);
    type('/to do');
    expect(picker.isOpen).toBe(false);
    expect(menu().classList.contains('local-llm-template-menu-hidden')).toBe(true);
  });

  it('puts the chosen template in the box on Enter without sending it', () => {
    const { input, sent, type, key, picker } = setup();
    type('/');
    key('ArrowDown');
    key('Enter');
    expect(input.value).toBe('List every open task in my notes.');
    expect(sent).toEqual([]);
    expect(picker.isOpen).toBe(false);
    key('Enter');
    expect(sent).toEqual(['List every open task in my notes.']);
  });

  it('wraps with arrow keys, picks with Tab, and chooses by mouse', () => {
    const { input, type, key, menu } = setup();
    type('/');
    key('ArrowUp');
    key('Tab');
    expect(input.value).toBe('Translate this note to Spanish.');
    type('/s');
    const first = menu().querySelector('.local-llm-template-item') as HTMLElement;
    expect(first.textContent).toContain('/summarize');
    first.dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));
    expect(input.value).toBe('Summarize the active note in five bullet points.');
  });

  it('stays closed after Escape until the text changes, and sends "/x" as typed when nothing matches', () => {
    const { picker, sent, type, key } = setup();
    type('/su');
    key('Escape');
    expect(picker.isOpen).toBe(false);
    type('/su');
    expect(picker.isOpen).toBe(false);
    type('/sum');
    expect(picker.isOpen).toBe(true);
    type('/zzz');
    expect(picker.isOpen).toBe(false);
    key('Enter');
    expect(sent).toEqual(['/zzz']);
  });

  it('keeps the menu open when the box loses focus and gets it back before the menu closes', () => {
    vi.useFakeTimers();
    try {
      const { input, picker, sent, type, key } = setup();
      input.dispatchEvent(new Event('blur'));
      input.dispatchEvent(new Event('focus'));
      type('/to');
      vi.advanceTimersByTime(500);
      expect(picker.listedNames).toEqual(['todo']);
      key('Enter');
      expect(input.value).toBe('List every open task in my notes.');
      expect(sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes the menu shortly after the box loses focus', () => {
    vi.useFakeTimers();
    try {
      const { input, picker, type } = setup();
      type('/');
      input.dispatchEvent(new Event('blur'));
      expect(picker.isOpen).toBe(true);
      vi.advanceTimersByTime(200);
      expect(picker.isOpen).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never opens without templates', () => {
    const { picker, type } = setup([]);
    type('/');
    expect(picker.isOpen).toBe(false);
  });
});

describe('template notes', () => {
  it('reads the name from the file and the prompt from the body, keeping a frontmatter description', () => {
    expect(parseTemplateNote('summarize', 'Summarize this note.\n', 'Prompts/summarize.md'))
      .toEqual({ name: 'summarize', prompt: 'Summarize this note.', path: 'Prompts/summarize.md' });
    expect(parseTemplateNote('tasks', '---\ndescription: "Open tasks by folder"\ntags: [ai]\n---\n\nList every open task.\n'))
      .toEqual({ name: 'tasks', prompt: 'List every open task.', description: 'Open tasks by folder', path: undefined });
  });

  it('rewrites only the body, keeping frontmatter', () => {
    expect(writeTemplateBody('', 'Hello')).toBe('Hello\n');
    expect(writeTemplateBody('---\ndescription: x\n---\nold text\n', 'new text'))
      .toBe('---\ndescription: x\n---\n\nnew text\n');
  });

  it('cleans names and folders, and knows which paths are templates', () => {
    expect(templateName('open tasks: weekly?')).toBe('open-tasks-weekly');
    expect(templateName('a/b\\c')).toBe('abc');
    expect(templatesFolder('')).toBe('Prompts');
    expect(templatesFolder(' /AI//Prompts/ ')).toBe('AI/Prompts');
    expect(templatesFolder('file:/Users/someone/Documents')).toBe('Prompts');
    expect(isSafeTemplatesFolder('file:/Users/someone/Documents')).toBe(false);
    expect(isSafeTemplatesFolder('Prompts/subfolder')).toBe(true);
    expect(isSafeTemplatesFolder('')).toBe(true);
    expect(isSafeTemplatesFolder({})).toBe(false);
    expect(templatesFolder('../outside')).toBe('Prompts');
    expect(templatesFolder('AI/./Prompts')).toBe('Prompts');
    expect(templatesFolder('C:\\outside')).toBe('Prompts');
    expect(isTemplatePath('Prompts/summarize.md', 'Prompts')).toBe(true);
    expect(isTemplatePath('Prompts/sub/x.md', 'Prompts')).toBe(true);
    expect(isTemplatePath('Prompts/image.png', 'Prompts')).toBe(false);
    expect(isTemplatePath('PromptsOld/x.md', 'Prompts')).toBe(false);
    expect(isTemplatePath('Prompts/../outside.md', 'Prompts')).toBe(false);
  });

  it('never resolves, edits or deletes a template path outside its vault folder', async () => {
    const getFileByPath = vi.fn(() => null);
    const create = vi.fn(async (path: string) => Object.assign(new TFile(), { path }));
    const trashFile = vi.fn();
    const openFile = vi.fn();
    const app = {
      vault: { getFileByPath, create, getAbstractFileByPath: (path: string) => (path === 'Prompts' ? {} : null), process: vi.fn() },
      fileManager: { trashFile },
      workspace: { getLeaf: () => ({ openFile }) },
    };
    const store = new PromptTemplateStore(app as any, () => 'file:/Users/someone/Documents');
    const outside = { name: 'private', prompt: 'x', path: 'file:/Users/someone/Documents/private.md' };
    await store.remove(outside);
    await store.open(outside);
    expect(getFileByPath).not.toHaveBeenCalled();
    expect(trashFile).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
    expect(await store.save({ name: '../outside', prompt: 'x' })).toContain('cannot contain');
    expect(await store.save(outside)).toBeNull();
    expect(create).toHaveBeenCalledWith('Prompts/private.md', 'x\n');
    expect(getFileByPath).not.toHaveBeenCalled();
  });

  it('does not read an enumerated template path that traverses outside its folder', async () => {
    const cachedRead = vi.fn();
    const app = {
      vault: {
        getMarkdownFiles: () => [Object.assign(new TFile(), { path: 'Prompts/../private.md', basename: 'private' })],
        cachedRead,
      },
    };
    const store = new PromptTemplateStore(app as any, () => 'Prompts');
    await store.load();
    expect(cachedRead).not.toHaveBeenCalled();
    expect(store.list).toEqual([]);
  });
});

/** An in-memory stand-in for the vault folder of template notes. */
class FakeStore implements TemplateStore {
  list: PromptTemplate[];
  location = 'Prompts/';
  notes = new Map<string, string>();
  listeners = new Set<() => void>();
  constructor(templates: { name: string; prompt: string }[]) {
    this.list = templates.map((t) => ({ ...t, path: `Prompts/${t.name}.md` }));
    for (const t of this.list) this.notes.set(t.path!, t.prompt);
  }
  async save(t: PromptTemplate): Promise<string | null> {
    if (!this.list.includes(t)) this.list.push(t);
    const target = `Prompts/${t.name}.md`;
    if (t.path !== target && this.notes.has(target)) return `A note called ${t.name}.md is already in Prompts.`;
    if (t.path) this.notes.delete(t.path);
    t.path = target;
    this.notes.set(target, t.prompt);
    return null;
  }
  async remove(t: PromptTemplate): Promise<void> {
    this.list.splice(this.list.indexOf(t), 1);
    if (t.path) this.notes.delete(t.path);
  }
  onChange(l: () => void) { this.listeners.add(l); return () => this.listeners.delete(l); }
}

describe('PromptTemplatesModal', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  async function setup(templates: { name: string; prompt: string }[]) {
    const { PromptTemplatesModal } = await import('../src/views/PromptTemplatesModal');
    const store = new FakeStore(templates);
    let closed = 0;
    const modal = new PromptTemplatesModal({} as any, store, () => { closed++; });
    modal.open();
    const el = modal.modalEl;
    const names = () => [...el.querySelectorAll('.local-llm-templates-item-name')].map((e) => e.textContent);
    const type = (sel: string, value: string) => {
      const input = el.querySelector(sel) as HTMLInputElement | HTMLTextAreaElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    };
    const settle = async () => { await vi.advanceTimersByTimeAsync(500); };
    return { modal, el, names, type, store, settle, closed: () => closed };
  }

  it('lists the notes and writes edits to them shortly after typing', async () => {
    const { el, names, type, store, settle } = await setup([
      { name: 'summarize', prompt: 'Summarize this.' },
      { name: 'todo', prompt: 'List tasks.' },
    ]);
    expect(names()).toEqual(['/summarize', '/todo']);
    expect(el.querySelector('.local-llm-templates-folder')?.textContent).toBe('Prompts/');

    (el.querySelectorAll('.local-llm-templates-item')[1] as HTMLElement).click();
    expect((el.querySelector('.local-llm-templates-prompt') as HTMLTextAreaElement).value).toBe('List tasks.');
    type('.local-llm-templates-name', 'open tasks');
    type('.local-llm-templates-prompt', 'List every open task.');
    expect(store.notes.get('Prompts/todo.md')).toBe('List tasks.');
    await settle();
    expect(store.notes.has('Prompts/todo.md')).toBe(false);
    expect(store.notes.get('Prompts/open-tasks.md')).toBe('List every open task.');
    expect(names()).toEqual(['/summarize', '/open-tasks']);
  });

  it('creates a note once a new template has a name, and refuses a name already taken', async () => {
    const { el, names, type, store, settle } = await setup([{ name: 'todo', prompt: 'List tasks.' }]);
    (el.querySelector('.local-llm-templates-add') as HTMLButtonElement).click();
    expect(names()).toEqual(['/todo', 'Untitled']);
    expect(el.querySelector('.local-llm-templates-warning')?.textContent).toBe('Give it a name to save it.');

    type('.local-llm-templates-name', 'todo');
    expect(el.querySelector('.local-llm-templates-warning')?.textContent).toContain('/todo');
    await settle();
    expect(el.querySelector('.local-llm-templates-warning')?.textContent).toContain('already in Prompts');
    expect(store.notes.size).toBe(1);

    type('.local-llm-templates-name', 'weekly');
    type('.local-llm-templates-prompt', 'Review my week.');
    await settle();
    expect(store.notes.get('Prompts/weekly.md')).toBe('Review my week.');
    expect(names()).toEqual(['/todo', '/weekly']);
  });

  it('deletes the selected template and its note', async () => {
    const { el, names, store } = await setup([{ name: 'a', prompt: 'A' }, { name: 'b', prompt: 'B' }]);
    (el.querySelector('.local-llm-templates-delete') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(names()).toEqual(['/b']);
    expect([...store.notes.keys()]).toEqual(['Prompts/b.md']);
  });

  it('writes pending changes and drops an unnamed template when the window closes', async () => {
    const { modal, el, type, store, closed } = await setup([{ name: 'todo', prompt: 'List tasks.' }]);
    type('.local-llm-templates-prompt', 'List open tasks.');
    (el.querySelector('.local-llm-templates-add') as HTMLButtonElement).click();
    modal.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.notes.get('Prompts/todo.md')).toBe('List open tasks.');
    expect(store.list.map((t) => t.name)).toEqual(['todo']);
    expect(closed()).toBe(1);
  });

  it('shows a hint when there are no templates', async () => {
    const { el } = await setup([]);
    expect(el.querySelector('.local-llm-templates-empty')?.textContent).toBe('No templates yet.');
    expect(el.querySelector('.local-llm-templates-placeholder')).not.toBeNull();
  });
});
