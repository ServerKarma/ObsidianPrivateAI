// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { normalizeVaultPath, vaultPathOrNull } from '../../src/agent/vault/VaultPort';

describe('vault paths from the model', () => {
	it('keeps ordinary vault paths', () => {
		expect(vaultPathOrNull('Home/Water Heater.md')).toBe('Home/Water Heater.md');
		expect(vaultPathOrNull('/Home//Water Heater.md')).toBe('Home/Water Heater.md');
		expect(vaultPathOrNull('notes\\todo')).toBe('notes/todo');
	});

	it('never turns a path into a "file:" path that Obsidian would open from disk', () => {
		for (const raw of [
			'file:/Users/someone/.ssh/id_rsa',
			'FILE:/etc/passwd',
			' file:C:\\Users\\someone\\secret.md',
			'/file:/etc/passwd',
			'//file:/etc/passwd',
			'\\file:\\\\attacker.example\\share\\x.md',
			'./file:/etc/passwd',
			'C:\\Users\\someone\\secret.md',
			'https://example.com/secret.md',
		]) {
			expect(vaultPathOrNull(raw), raw).toBeNull();
			expect(() => normalizeVaultPath(raw), raw).toThrow('Path must stay inside the vault');
		}
	});

	it('rejects paths that leave the vault or reach hidden folders', () => {
		expect(vaultPathOrNull('../outside.md')).toBeNull();
		expect(vaultPathOrNull('.obsidian/plugins/x/data.json')).toBeNull();
		expect(vaultPathOrNull('')).toBeNull();
		expect(vaultPathOrNull(42)).toBeNull();
	});

	it('allows "file:" later in a path, where Obsidian treats it as an ordinary name', () => {
		expect(vaultPathOrNull('Notes/file: overview.md')).toBe('Notes/file: overview.md');
	});
});
