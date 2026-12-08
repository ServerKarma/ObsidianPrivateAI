/**
 * Paces how often a streaming answer is drawn.
 *
 * Every draw re-renders the whole message (answer and thinking) as Markdown, so drawing once
 * per streamed token costs time that grows with the length of the message, for every token.
 * A long answer from a fast model then keeps the window busy for minutes after the model has
 * finished, and clicks (Stop included) wait behind it. Here changes are only marked; the latest
 * state is drawn at most once per interval, and never more than half the time: after a draw
 * that took longer than the interval, the next one waits as long as that draw took.
 */
/** Shortest time between two draws of a streaming answer. */
export const STREAM_RENDER_INTERVAL_MS = 80;

export class StreamRenderPacer {
	private dirty = false;
	private stopped = false;
	private loop: Promise<void> | null = null;
	private wake: (() => void) | null = null;
	private timer: number | null = null;

	constructor(
		private readonly draw: () => Promise<void>,
		private readonly intervalMs = STREAM_RENDER_INTERVAL_MS,
		private readonly now: () => number = () => performance.now(),
	) {}

	/** Marks the message as changed; it is drawn on the next tick of the pacer. */
	request(): void {
		if (this.stopped) return;
		this.dirty = true;
		if (!this.loop) this.loop = this.run();
	}

	/** Stops drawing. Resolves once a draw in progress has finished; no further draws start. */
	async stop(): Promise<void> {
		this.stopped = true;
		this.dirty = false;
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		this.wake?.();
		await this.loop;
	}

	private pause(ms: number): Promise<void> {
		return new Promise((resolve) => {
			this.wake = resolve;
			this.timer = window.setTimeout(() => {
				this.timer = null;
				resolve();
			}, ms);
		});
	}

	private async run(): Promise<void> {
		let wait = this.intervalMs;
		try {
			while (!this.stopped) {
				await this.pause(wait);
				if (this.stopped || !this.dirty) break;
				this.dirty = false;
				const started = this.now();
				try {
					await this.draw();
				} catch {
					// A failed draw is retried with the next change.
				}
				wait = Math.max(this.intervalMs, this.now() - started);
			}
		} finally {
			this.wake = null;
			this.loop = null;
			// A change that arrived while the loop was ending gets a loop of its own.
			if (this.dirty && !this.stopped) this.loop = this.run();
		}
	}
}
