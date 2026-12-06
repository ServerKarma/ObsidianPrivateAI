/**
 * Caps model-supplied regex length before compilation. Matching uses RE2JS in
 * VaultSearch, so nested repeats cannot cause catastrophic backtracking.
 */

export const MAX_REGEX_LENGTH = 300;

/** Returns why the pattern is unsafe, or undefined when it is fine to run. */
export function unsafeRegexReason(pattern: string): string | undefined {
	if (pattern.length > MAX_REGEX_LENGTH) {
		return `the pattern is longer than ${MAX_REGEX_LENGTH} characters`;
	}
	return undefined;
}
