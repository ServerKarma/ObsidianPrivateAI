/**
 * Guards the grep tool against regular expressions that can take exponential time
 * (catastrophic backtracking). JavaScript can't interrupt a running RegExp, so one bad
 * pattern from the model would freeze Obsidian while it scans the vault.
 *
 * The check is deliberately simple: it rejects very long patterns and the classic
 * dangerous shape, a repeated group that itself contains a repeat, such as (a+)+ or (\w*\s?)*.
 */

export const MAX_REGEX_LENGTH = 300;

/** Returns why the pattern is unsafe, or undefined when it is fine to run. */
export function unsafeRegexReason(pattern: string): string | undefined {
	if (pattern.length > MAX_REGEX_LENGTH) {
		return `the pattern is longer than ${MAX_REGEX_LENGTH} characters`;
	}
	// One entry per open group: whether a quantifier appeared inside it.
	const groups: boolean[] = [];
	let inClass = false;
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === '\\') {
			i++;
			continue;
		}
		if (inClass) {
			if (c === ']') inClass = false;
			continue;
		}
		if (c === '[') {
			inClass = true;
		} else if (c === '(') {
			groups.push(false);
		} else if (c === ')') {
			const hadQuantifier = groups.pop() ?? false;
			const next = pattern[i + 1];
			const repeated = next === '+' || next === '*' || repeatsBrace(pattern.slice(i + 1));
			if (hadQuantifier && repeated) {
				return 'it repeats a group that already repeats, like (a+)+, which can take forever on long notes';
			}
			if (hadQuantifier && groups.length > 0) groups[groups.length - 1] = true;
			if (repeated && groups.length > 0) groups[groups.length - 1] = true;
		} else if (c === '+' || c === '*' || (c === '{' && repeatsBrace(pattern.slice(i)))) {
			if (groups.length > 0) groups[groups.length - 1] = true;
		}
	}
	return undefined;
}

/** True for a {n,} or {n,m} quantifier that allows a varying number of repeats. */
function repeatsBrace(rest: string): boolean {
	const m = /^\{(\d*)(,(\d*))?\}/.exec(rest);
	if (!m) return false;
	if (m[2] === undefined) return false; // {n} repeats a fixed number of times
	return m[3] === '' || Number(m[3]) > 1;
}
