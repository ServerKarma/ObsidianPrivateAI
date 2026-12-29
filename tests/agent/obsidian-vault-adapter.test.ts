// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { App, MarkdownView, TFile } from 'obsidian';
import { ObsidianVaultAdapter } from '../../src/agent/obsidian/ObsidianVaultAdapter';

describe('outside-vault editor boundary', () => {
	it('does not pass absolute or scheme paths to Obsidian vault lookups and writes', async () => {
		const getFileByPath = vi.fn();
		const create = vi.fn();
		const app = { vault: { getFileByPath, create } } as unknown as App;
		const adapter = new ObsidianVaultAdapter(app);
		for (const path of ['file:/Users/someone/private.md', 'C:/Users/someone/private.md', '../private.md']) {
			expect(adapter.getFile(path)).toBeNull();
			await expect(adapter.create(path, 'private')).rejects.toThrow('Path must stay inside the vault');
		}
		expect(getFileByPath).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
	});

	it('rejects a lookup that unexpectedly resolves outside the vault', () => {
		const outside = Object.assign(new TFile(), { path: 'file:/Users/someone/private.md' });
		const app = { vault: { getFileByPath: () => outside } } as unknown as App;
		expect(new ObsidianVaultAdapter(app).getFile('Notes/private.md')).toBeNull();
	});

	it('never lists outside or hidden files as vault files', () => {
		const file = (path: string) => Object.assign(new TFile(), {
			path, basename: path.split('/').pop()!.replace(/\.md$/, ''), extension: 'md', stat: { mtime: 1, size: 1 },
		});
		const app = { vault: { getFiles: () => [file('Notes/safe.md'), file('file:/Users/someone/private.md'), file('.obsidian/config.md')] } } as unknown as App;
		expect(new ObsidianVaultAdapter(app).listFiles().map((f) => f.path)).toEqual(['Notes/safe.md']);
	});

	it('reads only the active outside note, even when another outside tab is loaded', () => {
		const activePath = 'file:/Users/someone/Downloads/active.md';
		const otherPath = 'file:/Users/someone/Downloads/private.md';
		const active = Object.assign(new MarkdownView({ path: activePath }), { getViewData: () => 'active text' });
		const duplicate = Object.assign(new MarkdownView({ path: activePath }), { getViewData: () => 'stale text' });
		const other = Object.assign(new MarkdownView({ path: otherPath }), { getViewData: () => 'private text' });
		let focused: MarkdownView | null = active;
		const leaves = [{ view: duplicate }, { view: active }, { view: other }];
		const app = {
			workspace: {
				getActiveViewOfType: () => focused,
				getMostRecentLeaf: () => ({ view: active }),
				getLeavesOfType: () => leaves,
				rootSplit: {},
			},
		} as unknown as App;
		const adapter = new ObsidianVaultAdapter(app);
		expect(adapter.readOpenOutsideNote(activePath)).toBe('active text');
		expect(adapter.readOpenOutsideNote(otherPath)).toBeNull();
		focused = other;
		expect(adapter.readOpenOutsideNote(activePath)).toBeNull();
		expect(adapter.readOpenOutsideNote(otherPath)).toBe('private text');
		focused = null;
		expect(adapter.readOpenOutsideNote(activePath)).toBe('active text');
	});
});
