/**
 * Citation links in chat answers. The Sources row under an answer already lists the notes it
 * drew on, so a note link the model tacks on only to cite a source ("…rest. [[Journal/Today]]",
 * "(source: [[Boiler]])", a closing "Sources:" list) repeats it. These are taken out of the
 * answer as shown; links the answer talks about ("your [[Boiler]] note says…") stay. The
 * removed links' targets are returned so the Sources row still lists those notes.
 *
 * These patterns run on whatever the model writes, so two runs of optional whitespace must never
 * touch: `\s*,?\s*` can split the same spaces many ways, and repeated per link that takes
 * exponential time and freezes the app. Write `\s*(?:,\s*)?` instead.
 */

/** A note link: a [[wikilink]] (not an ![[embed]]) or a Markdown link that isn't a web or mail URL. */
const LINK = String.raw`(?:(?<!!)\[\[[^\]\n]+\]\]|(?<!!)\[[^\]\n]*\]\((?![a-z][a-z0-9+.-]*:)[^)\n]+\))`;
/** One or more links, joined by commas, semicolons, "and" or spaces. */
const LINKS = String.raw`${LINK}(?:\s*(?:(?:,|;|&|\band\b)\s*)?${LINK})*`;
/** What a model writes before a citation. */
const LABEL = String.raw`(?:sources?|references?|citations?|cited|see(?: also)?|from|based on|via|note|notes)\s*(?::\s*)?`;
/** "Sources:" as a heading or a line of its own, before a list of links. */
const LABEL_LINE = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?(?:sources?|references?|citations?)(?:\*\*|__)?\s*(?::\s*)?(?:(?:\*\*|__)\s*)?$/i;

/** "(source: [[X]])" or "[[[X]]]" anywhere in a line. */
const BRACKETED = new RegExp(String.raw`\s*[([](?:${LABEL})?${LINKS}[)\]]`, 'gi');
/** A citation after the end of a sentence, at the end of the line: "…rest. [[X]]", "…rest. Source: [[X]]." */
const AFTER_SENTENCE = new RegExp(String.raw`([.!?…]["'”’*_)]*)\s+(?:\*|_)*(?:${LABEL})?(?:\*|_)*${LINKS}(?:\*|_)*\s*(?:[.]\s*)?$`, 'i');
/** A line that is only a labelled citation: "Source: [[X]]", "- Sources: [[X]], [[Y]]". */
const LABELLED_LINE = new RegExp(String.raw`^\s*(?:[-*+]\s+)?(?:\*\*|__|\*|_)?${LABEL}(?:(?:\*\*|__|\*|_)\s*)?${LINKS}\s*(?:[.]\s*)?$`, 'i');
/** A line that is only links, in an optional list bullet: "[[X]]", "- [[X]]", "[[X]], [[Y]]". */
const LINKS_LINE = new RegExp(String.raw`^\s*(?:[-*+]\s+|\d+[.)]\s+)?${LINKS}\s*(?:[.]\s*)?$`, 'i');
const LINK_GLOBAL = new RegExp(LINK, 'g');

export interface StrippedAnswer {
	/** The answer to show. */
	text: string;
	/** Link targets taken out, as written (for the Sources row). */
	removed: string[];
}

/** The note a [[wikilink]] or Markdown link points to, as written (alias and URL encoding taken off). */
function linkTarget(link: string): string | null {
	const wiki = /^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(link);
	const raw = wiki ? wiki[1] : /\]\(([^)]+)\)$/.exec(link)?.[1];
	if (!raw) return null;
	let target = raw.trim().replace(/^<|>$/g, '');
	try {
		target = decodeURIComponent(target);
	} catch {
		// Keep it as written.
	}
	return target || null;
}

function collect(fragment: string, removed: string[]): void {
	for (const match of fragment.match(LINK_GLOBAL) ?? []) {
		const target = linkTarget(match);
		if (target) removed.push(target);
	}
}

/**
 * Takes citation-only note links out of an answer's Markdown. Fenced code is left alone. A
 * paragraph of nothing but links is kept unless it is labelled ("Sources:") or ends the
 * answer after prose that doesn't introduce it with a colon: a list of notes the user asked
 * for ("Here are your car notes:" then links) is the answer, not a citation.
 */
export function stripCitationLinks(markdown: string): StrippedAnswer {
	const removed: string[] = [];
	const lines = markdown.split('\n');
	const out: string[] = [];
	let inFence = false;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (/^\s*(```|~~~)/.test(line)) {
			inFence = !inFence;
			out.push(line);
			continue;
		}
		if (inFence) {
			out.push(line);
			continue;
		}

		// A "Sources:" line followed by a list of nothing but links: drop the whole block.
		if (LABEL_LINE.test(line)) {
			let j = i + 1;
			while (j < lines.length && lines[j].trim() === '') j++;
			let end = j;
			while (end < lines.length && LINKS_LINE.test(lines[end])) end++;
			if (end > j && (end === lines.length || lines[end].trim() === '')) {
				for (let k = j; k < end; k++) collect(lines[k], removed);
				i = end - 1;
				continue;
			}
		}

		if (LABELLED_LINE.test(line)) {
			collect(line, removed);
			continue;
		}

		let kept = line.replace(BRACKETED, (match) => {
			collect(match, removed);
			return '';
		});
		kept = kept.replace(AFTER_SENTENCE, (match, sentenceEnd: string) => {
			collect(match, removed);
			return sentenceEnd;
		});
		if (kept.trim() === '' && line.trim() !== '') continue;
		out.push(kept);
	}

	// A last paragraph of nothing but links, after prose that doesn't lead into it.
	let last = out.length - 1;
	while (last >= 0 && out[last].trim() === '') last--;
	if (last >= 0 && LINKS_LINE.test(out[last]) && !/^\s*([-*+]|\d+[.)])\s/.test(out[last])) {
		let prev = last - 1;
		const blankBefore = prev >= 0 && out[prev].trim() === '';
		while (prev >= 0 && out[prev].trim() === '') prev--;
		if (prev >= 0 && blankBefore && !/:\s*(\*\*|__)?\s*$/.test(out[prev])) {
			collect(out[last], removed);
			out.splice(prev + 1);
		}
	}

	return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(), removed };
}
