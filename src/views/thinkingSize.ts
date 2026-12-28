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
