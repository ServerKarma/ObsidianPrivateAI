import { describe, expect, it } from 'vitest';
import { stripCitationLinks } from '../src/views/citationLinks';

const strip = (text: string) => stripCitationLinks(text);

describe('citation links in answers', () => {
	it('drops a link tacked on after the last sentence', () => {
		const r = strip('Take a rest today.\n\nYou have got this. [[Journal/2026-01-05]]');
		expect(r.text).toBe('Take a rest today.\n\nYou have got this.');
		expect(r.removed).toEqual(['Journal/2026-01-05']);
	});

	it('drops labelled and bracketed citations, keeping the sentence', () => {
		expect(strip('Replaced on March 15. Source: [[Water Heater]].').text).toBe('Replaced on March 15.');
		expect(strip('Replaced on March 15 ([[Water Heater]]).').text).toBe('Replaced on March 15.');
		expect(strip('Replaced on March 15 (source: [Water Heater](Home/Water%20Heater.md)).').text).toBe('Replaced on March 15.');
		expect(strip('Replaced on March 15. [[Water Heater]], [[Plumber]]').removed).toEqual(['Water Heater', 'Plumber']);
		expect(strip('Done. *Source: [[A|the A note]]*').removed).toEqual(['A']);
	});

	it('drops a closing "Sources" list of links', () => {
		const r = strip('The filter is due in May.\n\n**Sources:**\n- [[Furnace Filter]]\n- [[Home/Roof Inspection.md|Roof]]');
		expect(r.text).toBe('The filter is due in May.');
		expect(r.removed).toEqual(['Furnace Filter', 'Home/Roof Inspection.md']);
		expect(strip('Due in May.\n\n## Sources\n\n[[Furnace Filter]]').text).toBe('Due in May.');
		expect(strip('Due in May.\n\nSources: [[Furnace Filter]], [[Roof]]').text).toBe('Due in May.');
	});

	it('drops a last paragraph of nothing but a link', () => {
		const r = strip('Due in May.\n\n[[Furnace Filter]]');
		expect(r.text).toBe('Due in May.');
		expect(r.removed).toEqual(['Furnace Filter']);
	});

	it('keeps links the answer talks about', () => {
		for (const text of [
			'Your [[Water Heater]] note says the warranty ends in 2030.',
			'I found it in [[Water Heater]].',
			'The note is [[Home/Water Heater.md]].',
			'Open [the dishwasher note](Home/Dishwasher%20Repair.md) for the plumber.',
		]) {
			expect(strip(text)).toEqual({ text, removed: [] });
		}
	});

	it('keeps a list of notes the user asked for', () => {
		const text = 'Here are your car notes:\n\n- [[Brake Job]]\n- [[Car Insurance]]';
		expect(strip(text)).toEqual({ text, removed: [] });
		const intro = 'These mention the plumber:\n\n[[Water Heater]], [[Dishwasher]]';
		expect(strip(intro)).toEqual({ text: intro, removed: [] });
	});

	it('leaves web links, embeds and code alone', () => {
		for (const text of [
			'See the manual. [manual](https://example.com/manual)',
			'Here it is. ![[diagram.png]]',
			'```\nDone. [[Not a citation]]\n```',
		]) {
			expect(strip(text)).toEqual({ text, removed: [] });
		}
	});

	// Overlapping optional whitespace in the patterns once made these take exponential time and
	// freeze Obsidian: 26 links took about 4 seconds, and each further link doubled it.
	it('stays fast on lines that almost match', () => {
		const links = Array(26).fill('[[Note]]').join(' ');
		for (const text of [
			`${links} are all about the house`,
			`Done. ${links} are all about the house`,
			`Source: ${links} are all about the house`,
			`(${links} are all about the house)`,
			`source${' '.repeat(2000)}x`,
		]) {
			const start = performance.now();
			expect(strip(text)).toEqual({ text, removed: [] });
			expect(performance.now() - start).toBeLessThan(500);
		}
	});
});
