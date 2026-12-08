// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { bestSnippet } from '../../src/agent/search/BM25Index';
import { tokenize } from '../../src/agent/search/tokenize';

const terms = (q: string) => [...new Set(tokenize(q))];

describe('bestSnippet', () => {
	it('picks the 3-line window with the most query terms, the earliest on a tie', () => {
		const body = ['intro', 'the families met', 'nothing here', 'a trust for the family', 'trusts and families', 'end'].join('\n');
		expect(bestSnippet(body, terms('family trust'))).toBe('the families met ⏎ nothing here ⏎ a trust for the family');
		expect(bestSnippet(body, terms('families'))).toBe('intro ⏎ the families met ⏎ nothing here');
	});

	it('matches stems and accents the way search does', () => {
		const body = ['one', 'two', 'three', 'four', 'Café payments stopped', 'six'].join('\n');
		expect(bestSnippet(body, terms('cafe payment stop'))).toBe('three ⏎ four ⏎ Café payments stopped');
		expect(bestSnippet(body, terms('zebra'))).toBe('one ⏎ two ⏎ three');
	});

	it('stays quick on a note of about 1.5 MB', () => {
		const line = 'notes from the weekly sync about the project budget and the trust paperwork';
		const body = Array.from({ length: 20000 }, (_, i) => `${i}: ${line}`).join('\n') + '\nShiba Sanctuary Trust';
		const started = performance.now();
		expect(bestSnippet(body, terms('shiba sanctuary trust'))).toContain('Shiba Sanctuary Trust');
		expect(bestSnippet(body, terms('trust paperwork'))).toContain('0: notes');
		// It used to tokenize every 3-line window: about 0.3 s per call on a note this size.
		expect(performance.now() - started).toBeLessThan(400);
	});
});
