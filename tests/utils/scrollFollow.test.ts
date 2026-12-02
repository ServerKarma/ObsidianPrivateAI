import { describe, expect, it } from 'vitest';
import { isNearBottom, SCROLL_UP_KEYS } from '../../src/views/scrollFollow';

describe('isNearBottom', () => {
	const box = (scrollTop: number) => ({ scrollHeight: 1000, clientHeight: 400, scrollTop });

	it('is true at the bottom and within a few pixels of it', () => {
		expect(isNearBottom(box(600))).toBe(true);
		expect(isNearBottom(box(580))).toBe(true);
	});

	it('is false once the reader has scrolled up', () => {
		expect(isNearBottom(box(500))).toBe(false);
		expect(isNearBottom(box(0))).toBe(false);
	});

	it('is true when the content fits without scrolling', () => {
		expect(isNearBottom({ scrollHeight: 300, clientHeight: 400, scrollTop: 0 })).toBe(true);
	});
});

describe('SCROLL_UP_KEYS', () => {
	it('covers the keys that scroll up', () => {
		expect([...SCROLL_UP_KEYS].sort()).toEqual(['ArrowUp', 'Home', 'PageUp']);
	});
});
