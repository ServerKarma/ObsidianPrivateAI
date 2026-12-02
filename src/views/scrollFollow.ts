/** How close (in pixels) to the bottom still counts as "at the bottom". */
export const FOLLOW_THRESHOLD_PX = 24;

/** Whether a scrollable element is scrolled to (or within a few pixels of) its bottom. */
export function isNearBottom(el: Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'scrollTop'>, threshold = FOLLOW_THRESHOLD_PX): boolean {
	return el.scrollHeight - el.clientHeight - el.scrollTop <= threshold;
}

/** Keys that move a scrolled view up, so a reader pressing them wants to stop following. */
export const SCROLL_UP_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'PageUp', 'Home']);
