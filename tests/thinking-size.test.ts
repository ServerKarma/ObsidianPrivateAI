import { describe, expect, it } from 'vitest';
import { thinkingSizeLabel } from '../src/views/thinkingSize';

describe('thinkingSizeLabel', () => {
	it('shows about how many tokens the thinking is, across all blocks', () => {
		expect(thinkingSizeLabel(['x'.repeat(1000), 'x'.repeat(539)])).toBe('~385 tokens');
	});

	it('groups thousands', () => {
		expect(thinkingSizeLabel(['x'.repeat(12000)])).toBe(`~${(3000).toLocaleString()} tokens`);
	});

	it('uses the singular for one token', () => {
		expect(thinkingSizeLabel(['Hm'])).toBe('~1 token');
	});

	it('is empty until there is text', () => {
		expect(thinkingSizeLabel([])).toBe('');
		expect(thinkingSizeLabel([''])).toBe('');
	});
});
