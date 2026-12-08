import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamRenderPacer } from '../../src/views/streamRender';

describe('StreamRenderPacer', () => {
	let clock = 0;
	beforeEach(() => {
		vi.useFakeTimers();
		clock = 0;
	});
	afterEach(() => vi.useRealTimers());

	it('draws once per interval however many changes arrive', async () => {
		const draw = vi.fn(async () => {});
		const pacer = new StreamRenderPacer(draw, 80, () => clock);
		for (let i = 0; i < 1000; i++) pacer.request();
		expect(draw).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(80);
		expect(draw).toHaveBeenCalledTimes(1);
		for (let i = 0; i < 1000; i++) pacer.request();
		await vi.advanceTimersByTimeAsync(80);
		expect(draw).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1000);
		expect(draw).toHaveBeenCalledTimes(2); // nothing new, nothing drawn
		pacer.request();
		await vi.advanceTimersByTimeAsync(80);
		expect(draw).toHaveBeenCalledTimes(3);
		await pacer.stop();
	});

	it('waits as long as a slow draw took before the next one', async () => {
		const draw = vi.fn(async () => { clock += 500; });
		const pacer = new StreamRenderPacer(draw, 80, () => clock);
		pacer.request();
		await vi.advanceTimersByTimeAsync(80);
		expect(draw).toHaveBeenCalledTimes(1);
		pacer.request();
		await vi.advanceTimersByTimeAsync(400);
		expect(draw).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(100);
		expect(draw).toHaveBeenCalledTimes(2);
		await pacer.stop();
	});

	it('stops at once and draws nothing after stop', async () => {
		const draw = vi.fn(async () => {});
		const pacer = new StreamRenderPacer(draw, 80, () => clock);
		pacer.request();
		await pacer.stop();
		pacer.request();
		await vi.advanceTimersByTimeAsync(1000);
		expect(draw).not.toHaveBeenCalled();
	});

	it('lets a draw in progress finish before stop resolves', async () => {
		let release: () => void = () => {};
		let finished = false;
		const draw = vi.fn(() => new Promise<void>((r) => { release = () => { finished = true; r(); }; }));
		const pacer = new StreamRenderPacer(draw, 80, () => clock);
		pacer.request();
		await vi.advanceTimersByTimeAsync(80);
		const stopped = pacer.stop();
		release();
		await stopped;
		expect(finished).toBe(true);
		expect(draw).toHaveBeenCalledTimes(1);
	});
});
