// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { applyParts, countChanges, diffParts, diffWords } from '../../src/agent/tools/lineDiff';

describe('diffParts', () => {
	it('splits an edit into separate numbered changes between unchanged lines', () => {
		const before = 'a\nb\nc\nd\ne';
		const after = 'a\nB\nc\nd\ne\nf';
		const parts = diffParts(before, after);
		expect(parts).toEqual([
			{ kind: 'same', lines: ['a'] },
			{ kind: 'change', index: 0, removed: ['b'], added: ['B'] },
			{ kind: 'same', lines: ['c', 'd', 'e'] },
			{ kind: 'change', index: 1, removed: [], added: ['f'] },
		]);
		expect(countChanges(parts)).toBe(2);
	});

	it('rebuilds the old text, the new text, or any mix of the two', () => {
		const before = '# List\n- milk\n- eggs\n- bread\nend';
		const after = '# Shopping list\n- milk\n- bread\n- butter\nend';
		const parts = diffParts(before, after);
		const n = countChanges(parts);
		expect(n).toBe(3);
		expect(applyParts(parts, new Set())).toBe(before);
		expect(applyParts(parts, new Set([0, 1, 2]))).toBe(after);
		expect(applyParts(parts, new Set([0]))).toBe('# Shopping list\n- milk\n- eggs\n- bread\nend');
		expect(applyParts(parts, new Set([1, 2]))).toBe('# List\n- milk\n- bread\n- butter\nend');
	});

	it('handles empty texts, identical texts and texts without line breaks', () => {
		expect(countChanges(diffParts('same', 'same'))).toBe(0);
		expect(applyParts(diffParts('', 'new\nlines'), new Set([0]))).toBe('new\nlines');
		expect(applyParts(diffParts('old', ''), new Set([0]))).toBe('');
		expect(diffParts('50 gallon', '80 gallon')).toEqual([{ kind: 'change', index: 0, removed: ['50 gallon'], added: ['80 gallon'] }]);
	});

	it('round-trips random edits for every choice of accepted changes', () => {
		let seed = 7;
		const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
		for (let round = 0; round < 200; round++) {
			const a = Array.from({ length: rand(12) }, () => `l${rand(5)}`);
			const b = a.filter(() => rand(4) > 0).flatMap((l) => (rand(5) === 0 ? [l, `n${rand(5)}`] : [l]));
			const parts = diffParts(a.join('\n'), b.join('\n'));
			expect(applyParts(parts, new Set())).toBe(a.join('\n'));
			expect(applyParts(parts, new Set([...Array(countChanges(parts)).keys()]))).toBe(b.join('\n'));
		}
	});
});

describe('diffWords', () => {
	it('marks only the words that changed', () => {
		const { removed, added } = diffWords('Replaced the 50 gallon heater', 'Replaced the 80 gallon heater');
		expect(removed.filter((p) => p.changed).map((p) => p.text)).toEqual(['50']);
		expect(added.filter((p) => p.changed).map((p) => p.text)).toEqual(['80']);
		expect(added.map((p) => p.text).join('')).toBe('Replaced the 80 gallon heater');
	});
});
