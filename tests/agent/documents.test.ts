import { describe, expect, it, vi } from 'vitest';
import { loadPdfJs, TFile } from 'obsidian';
import { canvasToText } from '../../src/agent/search/canvasText';
import { VaultSearch, PdfTextProvider } from '../../src/agent/search/VaultSearch';
import { createVaultTools } from '../../src/agent/tools/vaultTools';
import { PdfTextCache, pageText } from '../../src/agent/obsidian/PdfTextCache';
import { InMemoryVault } from '../mocks/InMemoryVault';

const CANVAS = JSON.stringify({
	nodes: [
		{ id: 'b', type: 'text', text: 'Sand the deck boards first', x: 400, y: 0, width: 200, height: 60 },
		{ id: 'a', type: 'text', text: 'Spring renovation plan', x: 0, y: 0, width: 200, height: 60 },
		{ id: 'g', type: 'group', label: 'Backyard', x: 0, y: 200, width: 600, height: 300 },
		{ id: 'f', type: 'file', file: 'Home/Deck stain.md', subpath: '#Colours', x: 0, y: 300, width: 200, height: 60 },
		{ id: 'l', type: 'link', url: 'https://example.com/stain', x: 300, y: 300, width: 200, height: 60 },
		{ id: 'blank', type: 'text', text: '   ', x: 0, y: 900 },
	],
	edges: [
		{ id: 'e1', fromNode: 'a', toNode: 'b', label: 'then' },
		{ id: 'e2', fromNode: 'a', toNode: 'f' },
	],
});

/** PDF text keyed by path, standing in for PDF.js. */
function pdfProvider(texts: Record<string, string>): PdfTextProvider & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		async getText(file) {
			calls.push(file.path);
			return texts[file.path] || undefined;
		},
	};
}

describe('canvasToText', () => {
	it('keeps the words on cards, linked files, links, groups and arrow labels in reading order', () => {
		expect(canvasToText(CANVAS)).toBe(
			[
				'Spring renovation plan',
				'Sand the deck boards first',
				'Group: Backyard',
				'Card showing Home/Deck stain.md#Colours',
				'Link: https://example.com/stain',
				'Arrow "then" from "Spring renovation plan" to "Sand the deck boards first"',
			].join('\n\n'),
		);
	});

	it('leaves out the JSON layout and tolerates broken files', () => {
		expect(canvasToText(CANVAS)).not.toMatch(/"x"|width|e1/);
		expect(canvasToText('not json')).toBe('');
		expect(canvasToText('{}')).toBe('');
		expect(canvasToText('{"nodes": [null, 3, {"type": "text", "text": 5}]}')).toBe('');
	});
});

describe('VaultSearch over canvases and PDFs', () => {
	const files = {
		'Plans/Renovation.canvas': CANVAS,
		'Manuals/Furnace.pdf': '%PDF-binary',
		'Manuals/Scan.pdf': '%PDF-binary',
		'Private/Taxes.pdf': '%PDF-binary',
		'Notes/Shopping.md': 'Buy milk',
	};
	const pdfs = {
		'Manuals/Furnace.pdf': '[Page 1]\nModel X200 furnace\n\n[Page 2]\nReplace the air filter every 90 days',
		'Private/Taxes.pdf': '[Page 1]\nfurnace tax credit',
	};
	const rules = () => ({ excludedFolders: ['Private'], excludedFilePatterns: [] });

	it('finds canvases by their card text and PDFs by their page text', async () => {
		const search = new VaultSearch(new InMemoryVault(files), rules, undefined, undefined, pdfProvider(pdfs));
		expect(await search.search('deck boards')).toEqual([expect.objectContaining({ path: 'Plans/Renovation.canvas', kind: 'canvas' })]);
		expect(await search.search('air filter')).toEqual([expect.objectContaining({ path: 'Manuals/Furnace.pdf', kind: 'pdf' })]);
		// The canvas JSON itself is not searchable.
		expect(await search.search('width height')).toEqual([]);
	});

	it('still finds a PDF without text by its name, and never reads excluded PDFs', async () => {
		const provider = pdfProvider(pdfs);
		const search = new VaultSearch(new InMemoryVault(files), rules, undefined, undefined, provider);
		expect((await search.search('scan')).map((h) => h.path)).toEqual(['Manuals/Scan.pdf']);
		expect(await search.search('tax credit')).toEqual([]);
		expect(provider.calls).not.toContain('Private/Taxes.pdf');
	});

	it('reads each PDF once until it changes', async () => {
		const vault = new InMemoryVault(files);
		const provider = pdfProvider(pdfs);
		const search = new VaultSearch(vault, rules, undefined, undefined, provider);
		await search.refresh();
		await search.refresh();
		expect(provider.calls.filter((p) => p === 'Manuals/Furnace.pdf')).toHaveLength(1);
		vault.set('Manuals/Furnace.pdf', '%PDF-changed');
		await search.refresh();
		expect(provider.calls.filter((p) => p === 'Manuals/Furnace.pdf')).toHaveLength(2);
	});

	it('greps the text of canvases and PDFs, not their raw contents', async () => {
		const search = new VaultSearch(new InMemoryVault(files), rules, undefined, undefined, pdfProvider(pdfs));
		expect(await search.grep('90 days')).toEqual([{ path: 'Manuals/Furnace.pdf', line: 5, text: 'Replace the air filter every 90 days' }]);
		expect(await search.grep('Backyard')).toEqual([{ path: 'Plans/Renovation.canvas', line: 5, text: 'Group: Backyard' }]);
		expect(await search.grep('%PDF')).toEqual([]);
		expect(await search.grep('"nodes"')).toEqual([]);
	});

	it('leaves PDFs out when no PDF reader is given', async () => {
		const search = new VaultSearch(new InMemoryVault(files), rules);
		expect(search.documents().map((f) => f.path).sort()).toEqual(['Notes/Shopping.md', 'Plans/Renovation.canvas']);
		expect(await search.search('furnace')).toEqual([]);
	});
});

describe('vault tools on canvases and PDFs', () => {
	function tools() {
		const vault = new InMemoryVault({
			'Plans/Renovation.canvas': CANVAS,
			'Manuals/Furnace.pdf': '%PDF-binary',
			'Manuals/Scan.pdf': '%PDF-binary',
		});
		const search = new VaultSearch(vault, undefined, undefined, undefined, pdfProvider({ 'Manuals/Furnace.pdf': '[Page 1]\nModel X200 furnace' }));
		const confirm = vi.fn(async () => true);
		const list = createVaultTools({ vault, search, confirm });
		const run = (name: string, args: Record<string, unknown>) => list.find((t) => t.name === name)!.run(args);
		return { run, confirm, vault };
	}

	it('labels canvas and PDF search results', async () => {
		const { run } = tools();
		expect(await run('search_notes', { query: 'X200 furnace' })).toMatch(/Manuals\/Furnace\.pdf \[PDF: text read from its pages\]/);
		expect(await run('search_notes', { query: 'renovation plan' })).toMatch(/Plans\/Renovation\.canvas \[canvas: text of its cards\]/);
	});

	it('reads the text of a canvas or PDF, also by bare name', async () => {
		const { run } = tools();
		const canvas = String(await run('read_note', { path: 'Renovation' }));
		expect(canvas).toMatch(/^# Plans\/Renovation\.canvas \(canvas: text of its cards; lines 1-/);
		expect(canvas).toContain('Sand the deck boards first');
		expect(canvas).not.toContain('"nodes"');
		expect(String(await run('read_note', { path: 'Manuals/Furnace.pdf' }))).toContain('Model X200 furnace');
		expect(String(await run('read_note', { path: 'Manuals/Scan.pdf' }))).toMatch(/No text could be read from this PDF/);
	});

	it('refuses to edit or append to a canvas or PDF, before asking the user', async () => {
		const { run, confirm, vault } = tools();
		await expect(run('edit_note', { path: 'Manuals/Furnace.pdf', old_text: 'PDF', new_text: 'x' })).rejects.toThrow(/can't be edited/);
		await expect(run('append_to_note', { path: 'Plans/Renovation.canvas', content: 'x' })).rejects.toThrow(/can't be edited/);
		expect(confirm).not.toHaveBeenCalled();
		expect(await vault.read('Plans/Renovation.canvas')).toBe(CANVAS);
	});
});

describe('PdfTextCache', () => {
	it('joins PDF.js text items, keeping line breaks', () => {
		expect(pageText([{ str: 'Model', hasEOL: false }, { str: ' X200', hasEOL: true }, { str: 'Filter   ', hasEOL: true }, { str: '' }])).toBe('Model X200\nFilter');
	});

	function setup(pages: string[][] | 'broken') {
		const stored: Record<string, string> = {};
		const pdf = Object.assign(new TFile(), { path: 'Manuals/Furnace.pdf', extension: 'pdf', stat: { mtime: 5, size: 100 } });
		const readBinary = vi.fn(async () => new ArrayBuffer(8));
		const app = {
			vault: {
				getFileByPath: (p: string) => (p === pdf.path ? pdf : null),
				readBinary,
				adapter: {
					exists: async (p: string) => p in stored,
					read: async (p: string) => stored[p],
					write: async (p: string, data: string) => {
						stored[p] = data;
					},
				},
			},
		};
		const getDocument = vi.fn((params: Record<string, unknown>) => ({
			promise:
				pages === 'broken'
					? Promise.reject(new Error('Invalid PDF structure'))
					: Promise.resolve({
						numPages: pages.length,
						getPage: async (n: number) => ({ getTextContent: async () => ({ items: pages[n - 1].map((str) => ({ str, hasEOL: true })) }) }),
						destroy: async () => undefined,
					}),
			params,
		}));
		vi.mocked(loadPdfJs).mockResolvedValue({ getDocument });
		const info = { path: pdf.path, basename: 'Furnace', extension: 'pdf', mtime: 5, size: 100 };
		return { app, info, readBinary, getDocument, stored };
	}

	it('reads every page with Obsidian\'s PDF.js from the file\'s bytes, once', async () => {
		const { app, info, readBinary, getDocument, stored } = setup([['Model X200'], [], ['Replace the filter']]);
		const cache = new PdfTextCache(app as any, 'plugin/pdf-text-cache.json');
		expect(await cache.getText(info)).toBe('[Page 1]\nModel X200\n\n[Page 3]\nReplace the filter');
		expect(await cache.getText(info)).toBe('[Page 1]\nModel X200\n\n[Page 3]\nReplace the filter');
		expect(readBinary).toHaveBeenCalledTimes(1);
		// Given the bytes, never a URL, and no eval.
		expect(getDocument.mock.calls[0][0]).toMatchObject({ isEvalSupported: false });
		expect(getDocument.mock.calls[0][0]).not.toHaveProperty('url');

		await cache.save();
		const reloaded = new PdfTextCache(app as any, 'plugin/pdf-text-cache.json');
		await reloaded.load();
		expect(await reloaded.getText(info)).toContain('Replace the filter');
		expect(readBinary).toHaveBeenCalledTimes(1);
		expect(JSON.parse(stored['plugin/pdf-text-cache.json']).entries['Manuals/Furnace.pdf'].mtime).toBe(5);
	});

	it('records a damaged PDF as having no text instead of failing search', async () => {
		const { app, info, readBinary } = setup('broken');
		const cache = new PdfTextCache(app as any, 'plugin/pdf-text-cache.json');
		expect(await cache.getText(info)).toBeUndefined();
		expect(await cache.getText(info)).toBeUndefined();
		expect(readBinary).toHaveBeenCalledTimes(1);
	});

	it('never resolves an outside-vault PDF path through Obsidian', async () => {
		const { app, info, readBinary } = setup([['private text']]);
		const lookup = vi.spyOn(app.vault, 'getFileByPath');
		const cache = new PdfTextCache(app as any, 'plugin/pdf-text-cache.json');
		expect(await cache.getText({ ...info, path: 'file:/Users/someone/private.pdf' })).toBeUndefined();
		expect(await cache.getText({ ...info, path: '../private.pdf' })).toBeUndefined();
		expect(lookup).not.toHaveBeenCalled();
		expect(readBinary).not.toHaveBeenCalled();
	});
});
