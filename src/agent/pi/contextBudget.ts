/**
 * Keeps a conversation inside the context the model has. Used by the chat agent and by the
 * research agents it sends out, which each have a conversation of their own.
 */
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { messageChars } from './compaction';

/** Share of the context window history may fill; the rest is left for the model's reply. */
export const HISTORY_SHARE = 0.75;
/** Rough characters per token, used where the server hasn't reported a token count. */
export const CHARS_PER_TOKEN = 3;
/** Room always left for the conversation, even when the instructions and tools fill most of a small context. */
export const MIN_HISTORY_CHARS = 4000;

/** Tool results kept whole when a long run no longer fits the context; older ones are shortened. */
const KEEP_RECENT_TOOL_RESULTS = 4;
/** How much of a shortened tool result is kept. */
const SHORTENED_RESULT_CHARS = 600;
export const SHORTENED_RESULT_NOTE = '[Older tool result shortened to fit the model\'s context. Run the tool again if you need it in full.]';

/**
 * Drops the oldest whole exchanges (cut only at user messages, so tool calls
 * stay paired with their results) until the history fits the context budget.
 * Leading system messages (the prompt and tool list) are always kept.
 */
export function pruneToBudget(messages: AgentMessage[], maxChars: number): AgentMessage[] {
	let lead = 0;
	while (lead < messages.length && messages[lead].role === 'system') lead++;
	if (lead > 0) {
		const rest = messages.slice(lead);
		const pruned = pruneToBudget(rest, maxChars);
		return pruned === rest ? messages : [...messages.slice(0, lead), ...pruned];
	}
	let total = messages.reduce((n, m) => n + messageChars(m), 0);
	let start = 0;
	while (total > maxChars) {
		let next = -1;
		for (let i = start + 1; i < messages.length; i++) {
			if (messages[i].role === 'user') {
				next = i;
				break;
			}
		}
		if (next < 0) break; // Only the current exchange is left; shorten its tool results below.
		for (let i = start; i < next; i++) total -= messageChars(messages[i]);
		start = next;
	}
	const kept = start === 0 ? messages : messages.slice(start);
	return total > maxChars ? shortenToolResults(kept, total, maxChars) : kept;
}

function shortenText(content: ToolResultContent, keepChars: number): ToolResultContent {
	const text = content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
	const head = keepChars > 0 && text.length > keepChars ? `${text.slice(0, keepChars)}…\n` : keepChars > 0 ? `${text}\n` : '';
	return [{ type: 'text', text: `${head}${SHORTENED_RESULT_NOTE}` }];
}

type ToolResultContent = Array<{ type: 'text'; text: string } | { type: string; text?: string }>;

/**
 * A long research run (one question, many tool calls) can outgrow the context on its own.
 * Then the oldest tool results are shortened, oldest first, until it fits: first to their
 * opening lines, then to a note. The newest few stay whole, and every tool call keeps its
 * result, so the model still sees what it did and can run a call again. The model's own
 * words (its notes on what it found) are never cut.
 */
function shortenToolResults(messages: AgentMessage[], total: number, maxChars: number): AgentMessage[] {
	const resultIdx: number[] = [];
	messages.forEach((m, i) => {
		if (m.role === 'toolResult') resultIdx.push(i);
	});
	const older = resultIdx.slice(0, Math.max(0, resultIdx.length - KEEP_RECENT_TOOL_RESULTS));
	const out = [...messages];
	for (const keepChars of [SHORTENED_RESULT_CHARS, 0]) {
		for (const i of older) {
			if (total <= maxChars) return out;
			const m = out[i] as AgentMessage & { content: ToolResultContent };
			const before = messageChars(m);
			const shortened = { ...m, content: shortenText(m.content, keepChars) } as AgentMessage;
			const after = messageChars(shortened);
			if (after >= before) continue;
			out[i] = shortened;
			total -= before - after;
		}
	}
	return out;
}
