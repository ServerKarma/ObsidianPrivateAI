import { describe, expect, it, vi } from 'vitest';
import { answerSources, citedNotes, renderAnswerSources, SOURCES_SHOWN } from '../src/views/answerSources';

function fakeApp(paths: string[]) {
	const files = paths.map((path) => ({ path, basename: path.split('/').pop()!.replace(/\.md$/, '') }));
	return {
		metadataCache: {
			getFirstLinkpathDest: (link: string) =>
				files.find((f) => f.path === link || f.path === `${link}.md` || f.basename === link) ?? null,
		},
		vault: { getFileByPath: (path: string) => files.find((f) => f.path === path) ?? null },
	} as any;
}

function answer(html: string): HTMLElement {
	const el = document.createElement('div');
	el.innerHTML = html;
	return el;
}

const note = (path: string) => ({ path, title: path.split('/').pop()!.replace(/\.md$/, '') });

describe('sources under an answer', () => {
	it('finds the notes an answer links to, skipping links to notes that do not exist', () => {
		const app = fakeApp(['Home/Boiler.md', 'Home/Dishwasher Repair.md']);
		const el = answer(
			'<a class="internal-link" data-href="Boiler">x</a>' +
			'<a class="internal-link" href="Home/Dishwasher%20Repair.md">y</a>' +
			'<a class="internal-link" data-href="Made Up Note">z</a>' +
			'<a class="external-link" href="https://example.com">w</a>',
		);
		expect(citedNotes(app, el).map((n) => n.path)).toEqual(['Home/Boiler.md', 'Home/Dishwasher Repair.md']);
	});

	it('lists notes read first, then cited ones, each once', () => {
		const sources = answerSources(
			[note('A.md'), note('B.md')],
			[note('B.md'), note('C.md'), note('A.md')],
		);
		expect(sources.map((n) => n.path)).toEqual(['A.md', 'B.md', 'C.md']);
		expect(answerSources(undefined, [])).toEqual([]);
	});

	it('draws each source as an internal link the chat opens, and nothing when there are none', () => {
		const app = fakeApp(['Home/Boiler.md']);
		const parent = document.createElement('div');
		expect(renderAnswerSources(parent, app, [])).toBeNull();
		expect(parent.childElementCount).toBe(0);

		const row = renderAnswerSources(parent, app, [note('Home/Boiler.md')])!;
		expect(row.textContent).toContain('Sources');
		const link = row.querySelector('a.internal-link')!;
		expect(link.getAttribute('data-href')).toBe('Home/Boiler.md');
		expect(link.getAttribute('aria-label')).toBe('Home/Boiler.md');
		expect(link.textContent).toBe('Boiler');
	});

	it('greys out a note that was moved or deleted, so it is not a link', () => {
		const app = fakeApp([]);
		const row = renderAnswerSources(document.createElement('div'), app, [note('Gone.md')])!;
		expect(row.querySelector('a')).toBeNull();
		const chip = row.querySelector('.local-llm-source-missing')!;
		expect(chip.getAttribute('aria-label')).toBe('Moved or deleted: Gone.md');
	});

	it('does not look up an outside-vault path from saved source data', () => {
		const app = fakeApp(['file:/Users/someone/Documents/private.md']);
		const lookup = vi.spyOn(app.vault, 'getFileByPath');
		const row = renderAnswerSources(document.createElement('div'), app, [note('file:/Users/someone/Documents/private.md')])!;
		expect(lookup).not.toHaveBeenCalled();
		expect(row.querySelector('a')).toBeNull();
	});

	it(`folds sources past ${SOURCES_SHOWN} behind "+N more"`, () => {
		const paths = Array.from({ length: SOURCES_SHOWN + 2 }, (_, i) => `N${i}.md`);
		const row = renderAnswerSources(document.createElement('div'), fakeApp(paths), paths.map(note))!;
		expect(row.querySelectorAll('.local-llm-source-hidden')).toHaveLength(2);
		const more = row.querySelector<HTMLButtonElement>('.local-llm-sources-more')!;
		expect(more.textContent).toBe('+2 more');
		more.click();
		expect(row.querySelectorAll('.local-llm-source-hidden')).toHaveLength(0);
		expect(row.querySelector('.local-llm-sources-more')).toBeNull();
		expect(row.querySelectorAll('a.internal-link')).toHaveLength(SOURCES_SHOWN + 2);
	});
});
