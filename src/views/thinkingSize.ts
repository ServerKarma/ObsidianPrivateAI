/**
 * Usual characters per token in prose. The agent's context budget assumes fewer (CHARS_PER_TOKEN)
 * so it never overfills the model; here the number is only shown, so it aims to be close.
 */
const DISPLAY_CHARS_PER_TOKEN = 4;

/** The size of a thought process as the chat shows it: about how many tokens, empty while there is no text. */
export function thinkingSizeLabel(blocks: readonly string[]): string {
	const characters = blocks.reduce((sum, block) => sum + block.length, 0);
	if (characters === 0) return '';
	const tokens = Math.ceil(characters / DISPLAY_CHARS_PER_TOKEN);
	return `~${tokens.toLocaleString()} ${tokens === 1 ? 'token' : 'tokens'}`;
}

/** Shortest measured time that gives a steady speed; less than this and the number jumps around. */
const MIN_MEASURED_MS = 500;

/**
 * Estimates how fast the model writes. Only time between two pieces of its text counts, so the wait
 * for the first token, tool calls and reading a long prompt don't make the model look slower.
 */
export class GenerationSpeedMeter {
	private characters = 0;
	private elapsedMs = 0;
	private lastAt: number | null = null;

	/** Text the model wrote, thinking or answer, at `now` (ms). */
	add(text: string, now: number): void {
		if (this.lastAt !== null) {
			this.characters += text.length;
			this.elapsedMs += now - this.lastAt;
		}
		this.lastAt = now;
	}

	/** The model stopped writing, such as for a tool call. The next text starts a new stretch. */
	pause(): void {
		this.lastAt = null;
	}

	/** Estimated tokens per second, or undefined while there is too little to go on. */
	tokensPerSecond(): number | undefined {
		if (this.elapsedMs < MIN_MEASURED_MS || this.characters === 0) return undefined;
		return this.characters / DISPLAY_CHARS_PER_TOKEN / (this.elapsedMs / 1000);
	}
}

/** A speed as the chat shows it: one decimal when slow, whole numbers from 10 up. */
export function speedLabel(tokensPerSecond: number): string {
	const rounded = tokensPerSecond < 9.95 ? Math.round(tokensPerSecond * 10) / 10 : Math.round(tokensPerSecond);
	return `~${rounded.toLocaleString()} tok/s`;
}
