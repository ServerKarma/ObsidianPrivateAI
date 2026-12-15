// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { App, MarkdownView } from 'obsidian';
import { ObsidianVaultAdapter } from '../../src/agent/obsidian/ObsidianVaultAdapter';

describe('outside-vault editor boundary', () => {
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
