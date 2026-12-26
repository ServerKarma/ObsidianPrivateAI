/**
 * Reads the model's real context length out of the error a server sends when a request doesn't
 * fit. Jan and other OpenAI-compatible servers have no way to ask for it up front, so this is
 * the only place it can be learned from.
 */
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

/** Anything below this is some other number in the message, not a context length. */
const MIN_CONTEXT_TOKENS = 512;

const LIMIT_PATTERNS = [
	// llama.cpp (also behind Jan): "request (9120 tokens) exceeds the available context size (8192 tokens)"
	/context size(?: is)?\s*\(?([\d,]+)/i,
	// LM Studio: "(n_keep: 9120 >= n_ctx: 4096)"
	/n_ctx\W{1,4}([\d,]+)/i,
	// vLLM and others: "maximum context length is 8192 tokens", "maximum context length (8192)"
	/context length(?: is| of)?\s*\(?([\d,]+)/i,
];

/** Whether the turn ended because the server refused a request that was too long for the model. */
export function endedInOverflow(messages: readonly AgentMessage[]): boolean {
	const last = messages[messages.length - 1];
	return last?.role === 'assistant' && isContextOverflow(last);
}

/** The context length named in a "too long" error, or undefined when it names none. */
export function contextLimitFromError(message: string): number | undefined {
	for (const pattern of LIMIT_PATTERNS) {
		const tokens = Number(pattern.exec(message)?.[1]?.replace(/,/g, ''));
		if (tokens >= MIN_CONTEXT_TOKENS) return tokens;
	}
	return undefined;
}
