/** Waits for the next turn of the event loop (supplied by the host; a no-op in plain Node). */
export type Pause = () => Promise<void>;

/**
 * Long scans over the vault (building the index, grep) run on the same thread as Obsidian's
 * interface. A scan calls tick() between files; about every 25 ms of work it pauses, so clicks
 * and drawing get in between instead of waiting for the whole scan.
 */
export function uiYielder(pause: Pause | undefined, budgetMs = 25): () => Promise<void> {
	let since = performance.now();
	return async () => {
		if (!pause || performance.now() - since < budgetMs) return;
		await pause();
		since = performance.now();
	};
}
