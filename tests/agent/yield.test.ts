// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { uiYielder } from '../../src/agent/search/yieldToUi';
import { VaultSearch } from '../../src/agent/search/VaultSearch';
import { InMemoryVault } from '../mocks/InMemoryVault';

describe('letting the interface run during long scans', () => {
	it('pauses once the work since the last pause passes the budget', async () => {
		const pause = vi.fn(async () => {});
		const tick = uiYielder(pause, 0);
		await tick();
		await tick();
		expect(pause).toHaveBeenCalledTimes(2);
		await uiYielder(undefined, 0)();
	});

	it('pauses while indexing and grepping a large vault', async () => {
		const files: Record<string, string> = {};
		const line = 'weekly sync notes about the project budget and the trust paperwork\n';
		for (let i = 0; i < 300; i++) files[`Notes/note ${i}.md`] = line.repeat(400);
		const vault = new InMemoryVault(files);
		const pause = vi.fn(async () => {});
		const search = new VaultSearch(vault, () => undefined, undefined, pause);
		await search.refresh();
		expect(pause.mock.calls.length).toBeGreaterThan(0);

		const big: Record<string, string> = {};
		for (let i = 0; i < 200; i++) big[`Notes/note ${i}.md`] = line.repeat(3000);
		const grepPause = vi.fn(async () => {});
		const grepSearch = new VaultSearch(new InMemoryVault(big), () => undefined, undefined, grepPause);
		expect(await grepSearch.grep('not anywhere')).toEqual([]);
		expect(grepPause.mock.calls.length).toBeGreaterThan(0);
	});
});
