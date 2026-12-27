// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createVaultTools, ChangeDecision, ChangeRequest, DECLINED_MESSAGE } from '../../src/agent/tools/vaultTools';
import { createVaultMcpServer } from '../../src/agent/mcp/vaultMcpServer';
import { connectInProcess } from '../../src/agent/mcp/inProcessClient';
import { VaultSearch } from '../../src/agent/search/VaultSearch';
import { InMemoryVault } from '../mocks/InMemoryVault';

const FIXTURE = {
	'Home/Water Heater Replacement.md': '# Water Heater Replacement\n\nReplaced the 50 gallon water heater on 2024-03-15.\nCost: $1,850 installed.',
	'Home/Dishwasher Repair.md': '# Dishwasher Repair\n\nFixed the drain pump in May.',
	'Recipes/Sourdough.md': '# Sourdough\n\n500g flour, 350g water.',
	'Private/Diary.md': 'secret water heater thoughts',
	'Home/.private/Diary.md': 'hidden water heater thoughts',
};

let client: Client | null = null;
afterEach(async () => {
	await client?.close();
	client = null;
});

async function setup(allowWrites = true, answer: ChangeDecision | (() => Promise<ChangeDecision>) = true, enableAnswer?: boolean) {
	const vault = new InMemoryVault(FIXTURE);
	const search = new VaultSearch(vault, () => ({ excludedFolders: ['Private'] }));
	const asked: ChangeRequest[] = [];
	const tools = createVaultTools({
		vault,
		search,
		confirm: async (r) => {
			asked.push(r);
			return typeof answer === 'function' ? answer() : answer;
		},
	});
	let writes = allowWrites;
	const enableAsked: string[] = [];
	const server = createVaultMcpServer(tools, {
		version: 'test',
		allowWrites: () => writes,
		// Stands in for the "turn on note changes?" dialog.
		requestWrites: enableAnswer === undefined ? undefined : async (tool) => {
			enableAsked.push(tool.name);
			if (enableAnswer) writes = true;
			return enableAnswer;
		},
	});
	client = await connectInProcess(server, 'test');
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const r = await client!.callTool({ name, arguments: args });
		const text = (r.content as Array<{ text: string }>).map((c) => c.text).join('\n');
		return { text, isError: !!r.isError };
	};
	return { vault, call, asked, enableAsked, setWrites: (v: boolean) => (writes = v), writesOn: () => writes };
}

describe('read-only by default', () => {
	it('lists write tools while changes are off, so the model can ask to use one', async () => {
		await setup(false, true, false);
		const { tools } = await client!.listTools();
		expect(tools.map((t) => t.name)).toContain('edit_note');
	});

	it('asks to turn changes on at the first write, and changes nothing when the user says no', async () => {
		const { vault, call, asked, enableAsked, writesOn } = await setup(false, true, false);
		const before = vault.read('Home/Water Heater Replacement.md');

		for (const [name, args] of [
			['edit_note', { path: 'Home/Water Heater Replacement.md', old_text: '50 gallon', new_text: '80 gallon' }],
			['move_note', { from: 'Home/Water Heater Replacement.md', to: 'Archive/Water Heater.md' }],
			['delete_note', { path: 'Home/Water Heater Replacement.md' }],
			['create_note', { path: 'New.md', content: 'x' }],
			['append_to_note', { path: 'Home/Water Heater Replacement.md', content: 'x' }],
		] as Array<[string, Record<string, unknown>]>) {
			const result = await call(name, args);
			expect(result.isError).toBe(true);
			expect(result.text).toContain('the user chose to keep it off');
		}

		expect(enableAsked).toEqual(['edit_note', 'move_note', 'delete_note', 'create_note', 'append_to_note']);
		// The per-change dialog never opened, and nothing in the vault moved.
		expect(asked).toEqual([]);
		expect(writesOn()).toBe(false);
		expect(await vault.read('Home/Water Heater Replacement.md')).toBe(await before);
		expect(vault.getFile('New.md')).toBeNull();
		expect(vault.getFile('Archive/Water Heater.md')).toBeNull();
	});

	it('still asks to approve the change itself after the user turns changes on', async () => {
		const { vault, call, asked, enableAsked, writesOn } = await setup(false, true, true);
		const result = await call('create_note', { path: 'New.md', content: 'hello' });
		expect(result.isError).toBe(false);
		expect(enableAsked).toEqual(['create_note']);
		expect(asked.map((r) => r.title)).toEqual(['Create New.md']);
		expect(writesOn()).toBe(true);
		expect(await vault.read('New.md')).toBe('hello');

		// Once on, it does not ask again.
		await call('append_to_note', { path: 'New.md', content: 'more' });
		expect(enableAsked).toEqual(['create_note']);
	});

	it('does not ask for read-only tools', async () => {
		const { call, enableAsked } = await setup(false, true, false);
		expect((await call('search_notes', { query: 'water heater' })).isError).toBe(false);
		expect(enableAsked).toEqual([]);
	});
});

describe('built-in MCP server', () => {
	it('publishes every vault tool with schemas and annotations', async () => {
		await setup();
		const { tools } = await client!.listTools();
		expect(tools.map((t) => t.name)).toEqual([
			'search_notes', 'grep_notes', 'list_notes', 'list_tags', 'get_open_notes', 'read_note',
			'create_note', 'edit_note', 'append_to_note', 'move_note', 'delete_note',
		]);
		const search = tools.find((t) => t.name === 'search_notes')!;
		expect(search.inputSchema).toMatchObject({ type: 'object', required: ['query'] });
		expect(search.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
		expect(tools.find((t) => t.name === 'delete_note')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
	});

	it('hides and refuses write tools when note changes are off', async () => {
		const { call, setWrites } = await setup(false);
		const { tools } = await client!.listTools();
		expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
		const r = await call('delete_note', { path: 'Recipes/Sourdough.md' });
		expect(r).toMatchObject({ isError: true });
		expect(r.text).toMatch(/turned off/);
		setWrites(true);
		expect((await client!.listTools()).tools.some((t) => t.name === 'delete_note')).toBe(true);
	});

	it('searches, greps and reads, never showing excluded notes', async () => {
		const { call } = await setup();
		const found = await call('search_notes', { query: 'water heater' });
		expect(found.text.split('\n')[0]).toContain('Home/Water Heater Replacement.md');
		expect(found.text).not.toContain('Private/');

		const grep = await call('grep_notes', { pattern: '$1,850' });
		expect(grep.text).toBe('Home/Water Heater Replacement.md:4: Cost: $1,850 installed.');

		const read = await call('read_note', { path: 'Water Heater Replacement' });
		expect(read.text).toContain('2024-03-15');
		expect(read.text).toMatch(/^# Home\/Water Heater Replacement.md \(lines 1-4 of 4/);

		expect((await call('read_note', { path: 'Private/Diary.md' })).isError).toBe(true);
		expect((await call('read_note', { path: 'Home/.private/Diary.md' })).isError).toBe(true);
		expect((await call('create_note', { path: 'Home/.private/New', content: 'x' })).isError).toBe(true);
		expect((await call('read_note', { path: '../outside.md' })).text).toMatch(/inside the vault/);
		expect((await call('list_notes', { folder: 'Home' })).text.split('\n')).toHaveLength(2);
	});

	it('replaces control characters in search snippets', async () => {
		const { vault, call } = await setup();
		vault.set('Home/Odd.md', 'zebracrossing\u0000hidden\u0007bell\u007fdel\ttab');
		const found = await call('search_notes', { query: 'zebracrossing' });
		expect(found.text).toContain('zebracrossing hidden bell del\ttab');
		expect(found.text).not.toMatch(/[\u0000\u0007\u007f]/);
	});

	it('filters by tag and lists tags', async () => {
		const { vault, call } = await setup();
		vault.set('Home/Garden.md', '---\ntags: [personal, home/outdoor]\n---\nWater the garden beds.');
		vault.set('Private/Tagged.md', '#personal water secret');
		const found = await call('search_notes', { query: 'water', tags: '#personal' });
		expect(found.text.split('\n')[0]).toContain('Home/Garden.md');
		expect(found.text).not.toContain('Water Heater');
		expect(found.text).not.toContain('Private/');
		expect((await call('grep_notes', { pattern: 'water', tags: 'home' })).text).toBe('Home/Garden.md:4: Water the garden beds.');
		expect((await call('list_notes', { tags: 'personal' })).text).toMatch(/^Home\/Garden.md /);
		expect((await call('list_notes', { tags: 'nope' })).text).toBe('No notes tagged #nope.');
		expect((await call('search_notes', { query: 'water', tags: 'nope' })).text).toMatch(/^No matching notes tagged #nope/);
		expect((await call('list_tags')).text).toBe('#home/outdoor (1 note)\n#personal (1 note)');
	});

	it('pages long notes', async () => {
		const { vault, call } = await setup();
		vault.set('Long.md', Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n'));
		const page = await call('read_note', { path: 'Long.md', start_line: 11, max_lines: 5 });
		expect(page.text).toContain('lines 11-15 of 30');
		expect(page.text).toContain('line 15');
		expect(page.text).not.toContain('\nline 16');
		expect(page.text).toContain('start_line 16');
	});

	it('creates, edits, appends, moves and trashes notes once each change is approved', async () => {
		const { vault, call, asked } = await setup();
		expect((await call('create_note', { path: 'Projects/Garden', content: 'Plant tomatoes' })).text).toBe('Created Projects/Garden.md (14 characters).');
		expect((await call('create_note', { path: 'Projects/Garden.md', content: 'x' })).isError).toBe(true);

		expect((await call('edit_note', { path: 'Projects/Garden.md', old_text: 'tomatoes', new_text: 'peppers' })).isError).toBe(false);
		expect(await vault.read('Projects/Garden.md')).toBe('Plant peppers');
		expect((await call('edit_note', { path: 'Projects/Garden.md', old_text: 'missing', new_text: '' })).text).toMatch(/not found/);

		await call('append_to_note', { path: 'Projects/Garden.md', content: 'Water daily' });
		expect(await vault.read('Projects/Garden.md')).toBe('Plant peppers\nWater daily');

		await call('move_note', { from: 'Projects/Garden.md', to: 'Archive/Garden.md' });
		expect(vault.getFile('Archive/Garden.md')).not.toBeNull();

		await call('delete_note', { path: 'Archive/Garden.md' });
		expect(vault.trashed).toEqual(['Archive/Garden.md']);
		expect((await call('create_note', { path: 'Private/new.md', content: 'x' })).text).toMatch(/excluded/);

		expect(asked.map((r) => r.action)).toEqual(['create', 'edit', 'append', 'move', 'delete']);
		expect(asked[1]).toMatchObject({ path: 'Projects/Garden.md', before: 'tomatoes', after: 'peppers' });
		expect(asked[3]).toMatchObject({ path: 'Projects/Garden.md', toPath: 'Archive/Garden.md' });
	});

	it('changes nothing when a change is denied, or the confirmation fails', async () => {
		for (const answer of [false, async () => { throw new Error('dialog crashed'); }] as const) {
			const { vault, call } = await setup(true, answer as any);
			const before = new Map(vault.files);
			const attempts = [
				await call('create_note', { path: 'New.md', content: 'x' }),
				await call('edit_note', { path: 'Recipes/Sourdough.md', old_text: '500g', new_text: '1kg' }),
				await call('append_to_note', { path: 'Recipes/Sourdough.md', content: 'more' }),
				await call('move_note', { from: 'Recipes/Sourdough.md', to: 'Archive/Sourdough.md' }),
				await call('delete_note', { path: 'Recipes/Sourdough.md' }),
			];
			for (const a of attempts) expect(a).toEqual({ isError: true, text: DECLINED_MESSAGE });
			expect(vault.files).toEqual(before);
			expect(vault.trashed).toEqual([]);
		}
	});

	it('does not ask about changes that are invalid anyway, and never asks for reads', async () => {
		const { call, asked } = await setup();
		await call('edit_note', { path: 'Recipes/Sourdough.md', old_text: 'not in the note', new_text: 'x' });
		await call('create_note', { path: 'Recipes/Sourdough.md', content: 'x' });
		await call('search_notes', { query: 'water' });
		await call('read_note', { path: 'Recipes/Sourdough.md' });
		expect(asked).toEqual([]);
	});

	it('sends the touched lines and nearby context so the dialog can show a diff', async () => {
		const { call, asked } = await setup();
		await call('edit_note', { path: 'Home/Water Heater Replacement.md', old_text: '50 gallon', new_text: '80 gallon' });
		expect(asked[0].lines).toEqual({
			before: 'Replaced the 50 gallon water heater on 2024-03-15.',
			after: 'Replaced the 80 gallon water heater on 2024-03-15.',
			above: ['# Water Heater Replacement', ''],
			below: ['Cost: $1,850 installed.'],
		});
		await call('append_to_note', { path: 'Recipes/Sourdough.md', content: 'Bake at 250C.' });
		expect(asked[1].lines).toEqual({ before: '', after: 'Bake at 250C.', above: ['# Sourdough', '', '500g flour, 350g water.'], below: [] });
	});

	it('applies only the changes the user accepted, and tells the model what was left out', async () => {
		const { vault, call } = await setup(true, { accepted: [0, 2] });
		vault.set('Lists/Groceries.md', '# Groceries\n- milk\n- eggs\n- bread\nkeep this');
		const r = await call('edit_note', {
			path: 'Lists/Groceries.md',
			old_text: 'Groceries\n- milk\n- eggs\n- bread',
			new_text: 'Shopping list\n- milk\n- bread\n- butter',
		});
		expect(r.isError).toBe(false);
		// Change 1 (the heading) and 3 (butter) are in; change 2 (dropping eggs) is not.
		expect(await vault.read('Lists/Groceries.md')).toBe('# Shopping list\n- milk\n- eggs\n- bread\n- butter\nkeep this');
		expect(r.text).toContain('accepted only 2 of 3 changes');
		expect(r.text).toContain('change 2: kept "- eggs" (not deleted)');
	});

	it('treats accepting every change, or none, like Allow and Deny', async () => {
		const all = await setup(true, { accepted: [0] });
		expect((await all.call('edit_note', { path: 'Recipes/Sourdough.md', old_text: '500g', new_text: '1kg' })).text).toBe('Edited Recipes/Sourdough.md.');
		expect(await all.vault.read('Recipes/Sourdough.md')).toBe('# Sourdough\n\n1kg flour, 350g water.');

		const none = await setup(true, { accepted: [] });
		const r = await none.call('edit_note', { path: 'Recipes/Sourdough.md', old_text: '500g', new_text: '1kg' });
		expect(r).toEqual({ isError: true, text: DECLINED_MESSAGE });
		expect(await none.vault.read('Recipes/Sourdough.md')).toBe('# Sourdough\n\n500g flour, 350g water.');
	});

	it('changes nothing when a partly accepted edit finds its lines changed meanwhile', async () => {
		let vaultRef: InMemoryVault | null = null;
		const { vault, call } = await setup(true, async () => {
			vaultRef!.set('Lists/Groceries.md', '# Groceries\n- milk\n- eggs\n- bread (wholemeal)');
			return { accepted: [0] };
		});
		vaultRef = vault;
		vault.set('Lists/Groceries.md', '# Groceries\n- milk\n- eggs\n- bread');
		const r = await call('edit_note', { path: 'Lists/Groceries.md', old_text: 'Groceries\n- milk\n- eggs\n- b', new_text: 'Shopping\n- milk\n- b' });
		expect(r.isError).toBe(true);
		expect(r.text).toContain('changed while the user was reviewing');
		expect(await vault.read('Lists/Groceries.md')).toBe('# Groceries\n- milk\n- eggs\n- bread (wholemeal)');
	});

	it('re-checks the note after approval in case it changed meanwhile', async () => {
		let vaultRef: InMemoryVault | null = null;
		const { vault, call } = await setup(true, async () => {
			vaultRef!.set('Recipes/Sourdough.md', 'rewritten while the dialog was open');
			return true;
		});
		vaultRef = vault;
		const r = await call('edit_note', { path: 'Recipes/Sourdough.md', old_text: '500g', new_text: '1kg' });
		expect(r.isError).toBe(true);
		expect(await vault.read('Recipes/Sourdough.md')).toBe('rewritten while the dialog was open');
	});

	it('reports which notes are open', async () => {
		const { vault, call } = await setup();
		vault.active = 'Home/Dishwasher Repair.md';
		vault.open = ['Home/Dishwasher Repair.md', 'Private/Diary.md'];
		const r = await call('get_open_notes');
		expect(r.text).toContain('Active note: Home/Dishwasher Repair.md');
		expect(r.text).not.toContain('Private');
	});

	describe('a note opened from outside the vault', () => {
		const OUTSIDE = 'file:/Users/someone/Downloads/demo-rankings-2026-12-04-to-10.md';

		async function withOutsideNote(loaded = true) {
			const ctx = await setup();
			ctx.vault.active = OUTSIDE;
			ctx.vault.open = [OUTSIDE, 'Home/Dishwasher Repair.md'];
			if (loaded) ctx.vault.outsideTabs.set(OUTSIDE, '# Demo rankings\n\n1. Local agents\n2. Voice notes');
			return ctx;
		}

		it('is named by its file name and marked as outside the vault', async () => {
			const { call } = await withOutsideNote();
			const r = await call('get_open_notes');
			expect(r.text).toMatch(/^Active note: demo-rankings-2026-12-04-to-10\.md \(opened from outside the vault/);
			expect(r.text).not.toContain('/Users/');
			expect(r.text).toContain('- Home/Dishwasher Repair.md');
		});

		it('is read from its open tab by name or by its full path', async () => {
			const { call } = await withOutsideNote();
			for (const path of ['demo-rankings-2026-12-04-to-10.md', 'demo-rankings-2026-12-04-to-10', OUTSIDE]) {
				const r = await call('read_note', { path });
				expect(r.isError).toBe(false);
				expect(r.text).toContain('# demo-rankings-2026-12-04-to-10.md (lines 1-4 of 4; opened from outside the vault');
				expect(r.text).toContain('2. Voice notes');
			}
		});

		it('says plainly that it cannot be read when its tab is not loaded', async () => {
			const { call } = await withOutsideNote(false);
			const r = await call('read_note', { path: 'demo-rankings-2026-12-04-to-10.md' });
			expect(r.isError).toBe(true);
			expect(r.text).toContain('open from outside the vault');
			expect(r.text).not.toContain('search_notes');
		});

		it('cannot be edited, appended to, moved or deleted', async () => {
			const { vault, call, asked } = await withOutsideNote();
			for (const [name, args] of [
				['edit_note', { path: OUTSIDE, old_text: 'Voice', new_text: 'Video' }],
				['append_to_note', { path: 'demo-rankings-2026-12-04-to-10.md', content: 'x' }],
				['move_note', { from: 'demo-rankings-2026-12-04-to-10.md', to: 'Imported/Rankings.md' }],
				['delete_note', { path: 'demo-rankings-2026-12-04-to-10' }],
			] as Array<[string, Record<string, unknown>]>) {
				const r = await call(name, args);
				expect(r.isError, name).toBe(true);
				expect(r.text, name).toContain('cannot be searched, edited, moved or deleted');
			}
			expect(asked).toEqual([]);
			expect(vault.getFile('demo-rankings-2026-12-04-to-10.md')).toBeNull();
		});

		it('never reaches files on disk that are not open', async () => {
			const { call } = await withOutsideNote();
			const r = await call('read_note', { path: 'file:/Users/someone/Documents/other.md' });
			expect(r.isError).toBe(true);
			expect(r.text).toContain('Path must stay inside the vault');
			const c = await call('create_note', { path: 'file:/Users/someone/Documents/new.md', content: 'x' });
			expect(c.isError).toBe(true);
		});

		it('does not read an active outside note excluded by the visibility rules', async () => {
			const { vault, call } = await withOutsideNote();
			const hidden = 'file:/Users/someone/.private/credentials.md';
			vault.active = hidden;
			vault.open.push(hidden);
			vault.outsideTabs.set(hidden, 'hidden content');
			const workspace = await call('get_open_notes');
			expect(workspace.text).toContain('Active note: (none)');
			expect(workspace.text).not.toContain('credentials');
			for (const path of [hidden, 'credentials.md']) {
				const result = await call('read_note', { path });
				expect(result.isError).toBe(true);
				expect(result.text).not.toContain('hidden content');
			}
		});

		it('refuses "file:" paths hidden behind leading slashes', async () => {
			const { call, asked } = await withOutsideNote();
			for (const path of [`/${OUTSIDE}`, `//${OUTSIDE}`, `\\${OUTSIDE}`, '/file:\\\\attacker.example\\share\\x.md']) {
				const r = await call('read_note', { path });
				expect(r.isError, path).toBe(true);
				expect(r.text, path).toContain('Path must stay inside the vault');
				expect(r.text, path).not.toContain('Voice notes');
				const c = await call('create_note', { path, content: 'x' });
				expect(c.isError, path).toBe(true);
			}
			expect(asked).toEqual([]);
		});

		it('does not substitute an open outside note for a different path with the same name', async () => {
			const { call } = await withOutsideNote();
			for (const path of [
				'Archive/demo-rankings-2026-12-04-to-10.md',
				'file:/Users/someone/Documents/demo-rankings-2026-12-04-to-10.md',
			]) {
				const r = await call('read_note', { path });
				expect(r.isError).toBe(true);
				expect(r.text).not.toContain('Voice notes');
			}
		});

		it('keeps inactive outside tabs out of the workspace and refuses to read them', async () => {
			const { vault, call, asked } = await withOutsideNote();
			const other = 'file:/Users/someone/Documents/demo-rankings-2026-12-04-to-10.md';
			const differentlyNamed = 'file:/Users/someone/Documents/tax-return.md';
			vault.open.push(other);
			vault.open.push(differentlyNamed);
			vault.outsideTabs.set(other, 'a different private note');
			vault.outsideTabs.set(differentlyNamed, 'tax details');
			const workspace = await call('get_open_notes');
			expect(workspace.text).not.toContain('tax-return');
			expect(workspace.text).not.toContain('a different private note');
			const read = await call('read_note', { path: 'demo-rankings-2026-12-04-to-10.md' });
			expect(read.isError).toBe(false);
			expect(read.text).toContain('Voice notes');
			const inactive = await call('read_note', { path: other });
			expect(inactive.isError).toBe(true);
			expect(inactive.text).not.toContain('private note');
			expect((await call('read_note', { path: 'tax-return.md' })).isError).toBe(true);
			const exact = await call('read_note', { path: OUTSIDE });
			expect(exact.isError).toBe(false);
			expect(exact.text).toContain('Voice notes');
			const append = await call('append_to_note', { path: 'demo-rankings-2026-12-04-to-10.md', content: 'x' });
			expect(append.isError).toBe(true);
			expect(asked).toEqual([]);

			vault.active = 'Home/Dishwasher Repair.md';
			const afterSwitch = await call('get_open_notes');
			expect(afterSwitch.text).not.toContain('demo-rankings');
			for (const path of [OUTSIDE, other, differentlyNamed, 'demo-rankings-2026-12-04-to-10.md']) {
				const result = await call('read_note', { path });
				expect(result.isError).toBe(true);
				expect(result.text).not.toContain('Voice notes');
				expect(result.text).not.toContain('private note');
			}

			vault.active = other;
			const newlyActive = await call('read_note', { path: other });
			expect(newlyActive.isError).toBe(false);
			expect(newlyActive.text).toContain('a different private note');
			expect((await call('read_note', { path: OUTSIDE })).isError).toBe(true);
		});

		it('still lets a vault note with the same name win', async () => {
			const { vault, call } = await withOutsideNote();
			vault.set('Events/demo-rankings-2026-12-04-to-10.md', 'vault copy');
			const r = await call('read_note', { path: 'demo-rankings-2026-12-04-to-10.md' });
			expect(r.text).toContain('vault copy');
		});
	});
});
