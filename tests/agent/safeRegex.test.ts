import { describe, expect, it } from 'vitest';
import { unsafeRegexReason, MAX_REGEX_LENGTH } from '../../src/agent/search/safeRegex';

describe('unsafeRegexReason', () => {
	it.each(['meeting', 'TODO|FIXME', '\\d{4}-\\d{2}', '^#+ ', '(foo|bar)+', '(a+)+', '(a|aa)+$'])('allows bounded-length %s', (p) => {
		expect(unsafeRegexReason(p)).toBeUndefined();
	});

	it('rejects very long patterns', () => {
		expect(unsafeRegexReason('a'.repeat(MAX_REGEX_LENGTH + 1))).toMatch(/longer than/);
	});
});
