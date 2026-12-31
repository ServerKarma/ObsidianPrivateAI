import { describe, expect, it } from 'vitest';
import { GenerationSpeedMeter, speedLabel, thinkingSizeLabel } from '../src/views/thinkingSize';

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

describe('GenerationSpeedMeter', () => {
	/** `count` pieces of one token (4 characters), `gapMs` apart. */
	function write(meter: GenerationSpeedMeter, from: number, count: number, gapMs: number): number {
		let now = from;
		for (let i = 0; i < count; i++, now += gapMs) meter.add('abcd', now);
		return now;
	}

	it('measures tokens per second between pieces of text', () => {
		const meter = new GenerationSpeedMeter();
		write(meter, 5000, 101, 20);
		expect(meter.tokensPerSecond()).toBeCloseTo(50);
	});

	it('leaves out the time a tool call takes', () => {
		const meter = new GenerationSpeedMeter();
		const paused = write(meter, 0, 51, 20);
		meter.pause();
		write(meter, paused + 30000, 51, 20);
		expect(meter.tokensPerSecond()).toBeCloseTo(50);
	});

	it('gives no speed until enough was measured', () => {
		const meter = new GenerationSpeedMeter();
		expect(meter.tokensPerSecond()).toBeUndefined();
		write(meter, 0, 10, 20);
		expect(meter.tokensPerSecond()).toBeUndefined();
	});
});

describe('speedLabel', () => {
	it('keeps one decimal for slow models only', () => {
		expect(speedLabel(4.26)).toBe('~4.3 tok/s');
		expect(speedLabel(9.97)).toBe('~10 tok/s');
		expect(speedLabel(42.4)).toBe('~42 tok/s');
	});
});
