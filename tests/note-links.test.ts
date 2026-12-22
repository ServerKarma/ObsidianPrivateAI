import { describe, expect, it, vi } from 'vitest';
import { internalLinkFromEvent, linkTextOf, openNoteLink, resolveNoteLink } from '../src/views/noteLinks';

function fakeApp(paths: string[]) {
	const files = paths.map((path) => ({ path, basename: path.split('/').pop()!.replace(/\.md$/, '') }));
	const openLinkText = vi.fn().mockResolvedValue(undefined);
	const app = {
		metadataCache: {
			getFirstLinkpathDest: (link: string) =>
				files.find((f) => f.path === link || f.path === `${link}.md` || f.basename === link) ?? null
		},
		vault: { getFileByPath: (path: string) => files.find((f) => f.path === path) ?? null },
		workspace: { openLinkText }
	};
	return { app: app as any, openLinkText };
}

function anchor(attrs: Record<string, string>, text = 'link'): HTMLAnchorElement {
	const a = document.createElement('a');
	a.className = 'internal-link';
	for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
	a.textContent = text;
	return a;
}

describe('note links in chat answers', () => {
	it('finds the internal link a click landed on, even on text inside it', () => {
		const a = anchor({ 'data-href': 'Home/Boiler' });
		const inner = document.createElement('strong');
		a.appendChild(inner);
		document.body.appendChild(a);
		expect(internalLinkFromEvent({ target: inner } as unknown as MouseEvent)).toBe(a);
		const plain = document.createElement('span');
		expect(internalLinkFromEvent({ target: plain } as unknown as MouseEvent)).toBeNull();
		const external = document.createElement('a');
		external.className = 'external-link';
		expect(internalLinkFromEvent({ target: external } as unknown as MouseEvent)).toBeNull();
	});

	it('reads wikilinks from data-href and Markdown links from a URL-encoded href', () => {
		expect(linkTextOf(anchor({ 'data-href': 'Work/Q3 Plan.md', href: 'Work/Q3 Plan.md' }))).toBe('Work/Q3 Plan.md');
		expect(linkTextOf(anchor({ href: 'Work/Q3%20Plan.md' }))).toBe('Work/Q3 Plan.md');
		expect(linkTextOf(anchor({}))).toBeNull();
	});

	it('resolves full paths, names without .md, and links with a heading', () => {
		const { app } = fakeApp(['Work/Q3 Plan.md']);
		expect(resolveNoteLink(app, 'Work/Q3 Plan.md')?.path).toBe('Work/Q3 Plan.md');
		expect(resolveNoteLink(app, 'Q3 Plan')?.path).toBe('Work/Q3 Plan.md');
		expect(resolveNoteLink(app, 'Work/Q3 Plan.md#Goals')?.path).toBe('Work/Q3 Plan.md');
	});

	it('opens the note in a new tab, keeping the heading', async () => {
		const { app, openLinkText } = fakeApp(['Work/Q3 Plan.md']);
		expect(await openNoteLink(app, 'Q3 Plan#Goals', false)).toBe(true);
		expect(openLinkText).toHaveBeenCalledWith('Work/Q3 Plan.md#Goals', '', 'tab');
		await openNoteLink(app, 'Q3 Plan', 'split');
		expect(openLinkText).toHaveBeenLastCalledWith('Work/Q3 Plan.md', '', 'split');
	});

	it('never creates a note for a link to a note that does not exist', async () => {
		const { app, openLinkText } = fakeApp(['Work/Q3 Plan.md']);
		expect(await openNoteLink(app, 'Work/Made Up.md', false)).toBe(false);
		expect(openLinkText).not.toHaveBeenCalled();
	});

	it('refuses model-generated links outside the vault, including lookup by basename', async () => {
		const outside = 'file:/Users/someone/Downloads/private.md';
		const { app, openLinkText } = fakeApp(['Work/Q3 Plan.md', outside]);
		for (const path of [outside, '/file:/Users/someone/Downloads/private.md', '../private.md', '.obsidian/plugins/private-ai/data.json', 'private.md']) {
			expect(resolveNoteLink(app, path)).toBeNull();
			expect(await openNoteLink(app, path, false)).toBe(false);
		}
		expect(openLinkText).not.toHaveBeenCalled();
	});
});
