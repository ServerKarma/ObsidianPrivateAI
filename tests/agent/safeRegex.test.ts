import { describe, expect, it } from 'vitest';
import { unsafeRegexReason, MAX_REGEX_LENGTH } from '../../src/agent/search/safeRegex';

describe('unsafeRegexReason', () => {
	it.each(['meeting', 'TODO|FIXME', '\\d{4}-\\d{2}', '^#+ ', '(foo|bar)+', '(ab)*', '[(+)]+', '\\(a+\\)+', '(a{2})+'])('allows %s', (p) => {
		expect(unsafeRegexReason(p)).toBeUndefined();
	});

	it.each(['(a+)+', '(\\w*\\s?)*', '(x+x+)+y', '((a)+)*', '(a{1,})+', '(?:a|b+){2,}', '(\\d{2,5})+'])('rejects %s', (p) => {
		expect(unsafeRegexReason(p)).toMatch(/repeats a group/);
	});

	it('rejects very long patterns', () => {
		expect(unsafeRegexReason('a'.repeat(MAX_REGEX_LENGTH + 1))).toMatch(/longer than/);
	});
});
