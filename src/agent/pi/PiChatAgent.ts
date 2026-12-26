import { Agent, AgentMessage, AgentTool, StreamFn } from '@earendil-works/pi-agent-core';
import { createModels, createProvider } from '@earendil-works/pi-ai';
import type { Api, AuthContext, ClientIdentity, Model } from '@earendil-works/pi-ai';
// Imported directly, not through Pi's lazy loader: the plugin is bundled as CommonJS, and the
// lazy loader's dynamic import() leaves Pi's Models class uninitialized in that bundle.
import { stream as openAICompletionsStream, streamSimple as openAICompletionsStreamSimple } from '@earendil-works/pi-ai/api/openai-completions';
import { buildSystemPrompt } from './systemPrompt';
import { SummaryRequestMessage, cleanSummary, compactionSplit, historyChars, isCompacted, messageChars, summaryMessages, summaryRequest } from './compaction';
import { contextLimitFromError, endedInOverflow } from './contextOverflow';

export interface PiChatSettings {
	/** OpenAI-compatible chat completions URL, e.g. http://localhost:1234/v1/chat/completions */
	apiEndpoint: string;
	apiKey?: string;
	model?: string;
	/** User preferences appended to the system prompt. */
	systemPrompt: string;
	/** Max rounds of tool calls before the agent must answer; NO_TOOL_ROUND_LIMIT (0) for no limit. */
	maxToolRounds: number;
}

/** The model a turn goes to, and the context length it is loaded with when the server reports it. */
export interface ResolvedModel {
	id: string;
	contextWindow?: number;
}

/**
 * Context length put on Pi's model when the server doesn't report one (Jan or another
 * OpenAI-compatible server, or the model isn't loaded yet). Pi needs a number, but nothing is
 * trimmed, summarized or warned about because of it: the chat is sent whole until the server
 * says it is too long.
 */
export const FALLBACK_CONTEXT_WINDOW = 8192;

/** Share of the context window history may fill; the rest is left for the model's reply. */
export const HISTORY_SHARE = 0.75;
/** Rough characters per token, used where the server hasn't reported a token count. */
export const CHARS_PER_TOKEN = 3;
/** Room always left for the conversation, even when the instructions and tools fill most of a small context. */
const MIN_HISTORY_CHARS = 4000;
/** Times one question is made smaller and sent again after the server says it is too long. */
const MAX_OVERFLOW_RETRIES = 3;
/** A retry sends at most this share of the conversation the server just refused. */
const OVERFLOW_SHRINK = 0.7;
/** Share of the context window the summary request may fill. */
const SUMMARY_REQUEST_SHARE = 0.5;

/** maxToolRounds value for no limit: the agent works until it answers or the user stops it. */
export const NO_TOOL_ROUND_LIMIT = 0;

/** Rounds in a row that only repeat earlier calls before the model is told to move on, and before the run is stopped. */
const REPEAT_ROUNDS_NUDGE = 3;
const REPEAT_ROUNDS_STOP = 6;

/** Tools that change the vault: after one, repeating an earlier read is expected, not a loop. */
const WRITE_TOOLS = new Set(['create_note', 'edit_note', 'move_note', 'delete_note']);

/** Tool results kept whole when a long run no longer fits the context; older ones are shortened. */
const KEEP_RECENT_TOOL_RESULTS = 4;
/** How much of a shortened tool result is kept. */
const SHORTENED_RESULT_CHARS = 600;
export const SHORTENED_RESULT_NOTE = '[Older tool result shortened to fit the model\'s context. Run the tool again if you need it in full.]';

export type ChatAgentEvent =
	| { type: 'text'; delta: string }
	| { type: 'thinking'; delta: string }
	| { type: 'tool_start'; id: string; name: string; args: unknown }
	| { type: 'tool_end'; id: string; name: string; isError: boolean; resultText: string }
	/** Older messages are being summarized to make room (start), and how that went. */
	| { type: 'compaction'; phase: 'start' | 'done' | 'failed' }
	/** How full the model's context is, sent before each model call and after each reply. */
	| { type: 'context'; status: ContextStatus };

export interface ContextStatus {
	modelId: string;
	/** Context length the model runs with; 0 when the server hasn't said. */
	contextWindow: number;
	/** Whether the server gave contextWindow, up front or in an error about a request that was too long. */
	contextKnown: boolean;
	/** Tokens the last request used: the server's count after a reply, an estimate before. */
	usedTokens: number;
	/**
	 * How much of the room for the conversation it fills, from 0 to 1. Older messages are
	 * summarized from COMPACT_AT_SHARE, and left out past 1.
	 */
	fullness: number;
	/** Older messages were left out or tool results shortened to fit, for the request just sent. */
	trimmed: boolean;
	/** The chat starts with a summary of older messages. */
	compacted: boolean;
}

export interface PiChatAgentDeps {
	settings: () => PiChatSettings;
	/** Tools for this run (from the built-in MCP server). Empty array = plain chat. */
	loadTools: () => Promise<AgentTool[]>;
	/**
	 * Checks the server before each turn and names the model to use (e.g. the one loaded in
	 * the server) and its loaded context length. Throws a ChatAgentError with instructions when
	 * the server can't be used; returns undefined to fall back to the configured model.
	 */
	resolveModel?: () => Promise<ResolvedModel | undefined>;
	/** Override for tests; defaults to localStreamFn for the turn's model. */
	streamFn?: StreamFn;
	/** Override for tests; defaults to an OpenAI-compatible model built from settings. */
	buildModel?: (settings: PiChatSettings, modelId: string, contextWindow: number) => Model<Api>;
	/**
	 * Sends a summary request to the local model and returns its reply. When given, a chat that
	 * nears the context limit has its older messages summarized instead of dropped.
	 */
	summarize?: (messages: SummaryRequestMessage[], modelId: string, signal?: AbortSignal) => Promise<string>;
	now?: () => Date;
}

export interface ChatTurnOptions {
	/** Extra context placed ahead of the user's message (e.g. open notes). */
	context?: string;
	/** When false, the agent runs without tools for this turn. */
	useTools?: boolean;
}

export class ChatAgentError extends Error {}

export function baseUrlFromEndpoint(endpoint: string): string {
	return endpoint.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
}

/** An OpenAI-compatible Pi model for a local server (LM Studio, Ollama, llama.cpp, ...). */
export function buildLocalModel(settings: PiChatSettings, modelId: string, contextWindow = FALLBACK_CONTEXT_WINDOW): Model<'openai-completions'> {
	return {
		id: modelId,
		name: modelId,
		api: 'openai-completions',
		provider: 'local',
		baseUrl: baseUrlFromEndpoint(settings.apiEndpoint),
		reasoning: false,
		input: ['text'],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		// 0 = no max_tokens in the request: the model's own settings on the server decide.
		maxTokens: 0,
		compat: {
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: false,
			supportsStrictMode: false,
			maxTokensField: 'max_tokens',
		},
	};
}

/**
 * Pi never looks for credentials outside the plugin: no environment variables and no
 * credential files. The server address and key come from the plugin's settings only.
 */
const NO_AMBIENT_AUTH: AuthContext = {
	env: async () => undefined,
	fileExists: async () => false,
};

/**
 * How requests identify themselves to the local server: no attribution headers (Pi's default
 * names pi.dev), and a bare "pi" user agent without the operating system, runtime or CPU.
 */
export const LOCAL_CLIENT_IDENTITY: ClientIdentity = { attribution: null, userAgent: 'short' };

/**
 * Pi's stream function for one local model: a provider that knows only this model and
 * this server, with the key from settings.
 */
export function localStreamFn(model: Model<Api>, apiKey: string): StreamFn {
	const models = createModels({ authContext: NO_AMBIENT_AUTH, identity: LOCAL_CLIENT_IDENTITY });
	models.setProvider(createProvider({
		id: model.provider,
		name: 'Local AI server',
		baseUrl: model.baseUrl,
		auth: { apiKey: { name: 'Local AI server key', resolve: async () => ({ auth: { apiKey } }) } },
		models: [model],
		api: { stream: openAICompletionsStream, streamSimple: openAICompletionsStreamSimple },
	}));
	return (streamModel, context, options) => models.streamSimple(streamModel, context, options);
}

/**
 * The conversation without Pi's system messages. Pi puts the system prompt and tool list in a
 * leading system message; the chat keeps only the exchange, so a saved or restored chat always
 * gets the current prompt, date and tools on its next turn.
 */
function withoutSystemMessages(messages: readonly AgentMessage[]): AgentMessage[] {
	return messages.filter((m) => m.role !== 'system');
}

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

/**
 * Records the round's tool calls and says whether every one of them repeats a call
 * already made for this question. A vault change clears the record, since reading
 * a note again after changing it is expected.
 */
function onlyRepeats(assistantMessage: unknown, seen: Set<string>): boolean {
	const content = (assistantMessage as { content?: unknown }).content;
	const calls = (Array.isArray(content) ? content : []) as Array<{ type?: string; name?: string; arguments?: unknown }>;
	const keys = calls.filter((c) => c.type === 'toolCall').map((c) => `${c.name ?? ''} ${JSON.stringify(c.arguments ?? {})}`);
	const repeated = keys.length > 0 && keys.every((k) => seen.has(k));
	if (calls.some((c) => c.type === 'toolCall' && WRITE_TOOLS.has(c.name ?? ''))) seen.clear();
	else for (const k of keys) seen.add(k);
	return repeated;
}

/**
 * The chat agent: Pi's agent loop over an OpenAI-compatible local model,
 * with the vault tools from the built-in MCP server. Keeps the conversation
 * between turns; reset() starts a new chat.
 */
export class PiChatAgent {
	private history: AgentMessage[] = [];
	private running: Agent | null = null;
	/** Context length learned from a "too long" error, for servers that don't report it. Forgotten with the chat, as the model may be reloaded with another. */
	private learnedContext: { key: string; window: number } | null = null;

	constructor(private readonly deps: PiChatAgentDeps) {}

	get messages(): readonly AgentMessage[] {
		return this.history;
	}

	reset(): void {
		this.running?.abort();
		this.running = null;
		this.history = [];
		this.learnedContext = null;
	}

	/** Continues a saved chat: the next turn sees these messages as the conversation so far. */
	restore(messages: readonly AgentMessage[]): void {
		this.reset();
		this.history = withoutSystemMessages(messages);
	}

	/**
	 * Summarizes the older part of the chat with the local model when the chat, with the question
	 * about to be sent, nears the context budget. If the model can't give a summary, the chat is
	 * left as it is and the oldest exchanges are dropped as before.
	 */
	private async compactIfNeeded(model: Model<Api>, pendingChars: number, budgetChars: number, contextWindow: number,
		emit: (e: ChatAgentEvent) => void, signal?: AbortSignal): Promise<void> {
		const summarize = this.deps.summarize;
		if (!summarize) return;
		const split = compactionSplit(this.history, pendingChars, budgetChars);
		if (split < 0) return;
		const history = this.history;
		emit({ type: 'compaction', phase: 'start' });
		try {
			const request = summaryRequest(history.slice(0, split), Math.floor(contextWindow * SUMMARY_REQUEST_SHARE) * CHARS_PER_TOKEN);
			const reply = await new Promise<string>((resolve, reject) => {
				// Stop doesn't wait for the summary to finish.
				const onAbort = () => reject(new Error('Aborted'));
				if (signal?.aborted) return onAbort();
				signal?.addEventListener('abort', onAbort, { once: true });
				summarize(request, model.id, signal).then(resolve, reject).finally(() => signal?.removeEventListener('abort', onAbort));
			});
			const summary = cleanSummary(reply);
			if (!summary) throw new Error('The model gave no summary.');
			// A new chat started meanwhile: leave it alone.
			if (this.history !== history) return;
			this.history = [...summaryMessages(summary, model, this.deps.now?.().getTime()), ...history.slice(split)];
			emit({ type: 'compaction', phase: 'done' });
		} catch {
			if (signal?.aborted) {
				const err = new Error('Aborted');
				err.name = 'AbortError';
				throw err;
			}
			emit({ type: 'compaction', phase: 'failed' });
		}
	}

	async send(userText: string, onEvent: (e: ChatAgentEvent) => void, signal?: AbortSignal, options: ChatTurnOptions = {}): Promise<string> {
		const settings = this.deps.settings();
		const resolved = await this.deps.resolveModel?.();
		const modelId = resolved?.id || settings.model?.trim() || '';
		if (!modelId) {
			throw new ChatAgentError('No model is loaded. Load a chat model in your local AI server, or pick one in the Private Local AI settings.');
		}
		const useTools = options.useTools !== false;
		const tools = useTools ? await this.deps.loadTools() : [];
		const contextKey = `${settings.apiEndpoint}|${modelId}`;
		// Undefined when the server doesn't report it and hasn't refused a request yet. Then the chat is not limited.
		let contextWindow = resolved?.contextWindow ?? (this.learnedContext?.key === contextKey ? this.learnedContext.window : undefined);
		const model = (this.deps.buildModel ?? buildLocalModel)(settings, modelId, contextWindow ?? FALLBACK_CONTEXT_WINDOW);
		// History gets most of the window, leaving room for the reply, at roughly 3 characters per token.
		const systemPrompt = buildSystemPrompt(settings.systemPrompt, tools.length > 0, this.deps.now?.());
		// The instructions and tool list go with every request, so they come out of the room for history.
		const fixedChars = systemPrompt.length + JSON.stringify(tools.map((t) => ({ n: t.name, d: t.description, p: t.parameters }))).length;
		const budgetFor = (window: number) => Math.max(MIN_HISTORY_CHARS, Math.floor(window * HISTORY_SHARE) * CHARS_PER_TOKEN - fixedChars);
		let budgetChars = contextWindow === undefined ? Infinity : budgetFor(contextWindow);
		const content = options.context ? `${options.context}\n\nUser question: ${userText}` : userText;

		// A failing UI callback must not abort the agent run.
		const emit = (e: ChatAgentEvent) => {
			try {
				onEvent(e);
			} catch {
				// ignored
			}
		};
		if (contextWindow !== undefined) await this.compactIfNeeded(model, content.length, budgetChars, contextWindow, emit, signal);
		const status = (usedTokens: number, trimmed: boolean, messages: readonly AgentMessage[]): ContextStatus => ({
			modelId,
			fullness: Math.min(1, historyChars(withoutSystemMessages(messages)) / budgetChars),
			contextWindow: contextWindow ?? 0,
			contextKnown: contextWindow !== undefined,
			usedTokens,
			trimmed,
			compacted: isCompacted(withoutSystemMessages(messages)),
		});
		let trimmedThisTurn = false;
		/** Size of the conversation in the last request, before the system prompt and tools. */
		let sentChars = 0;

		let toolRounds = 0;
		let lastAssistant: unknown = null;
		let runaway = false;
		// Pi has no turn cap: past the soft limit tools are refused, and if the model
		// keeps calling them anyway the run is stopped.
		const limited = settings.maxToolRounds > NO_TOOL_ROUND_LIMIT;
		const hardLimit = settings.maxToolRounds + 2;
		// Long runs are only stopped when the model is stuck: round after round of calls it already made.
		const seenCalls = new Set<string>();
		let repeatRounds = 0;
		const apiKey = settings.apiKey || 'not-needed';
		const agent = new Agent({
			initialState: {
				systemPrompt,
				model,
				thinkingLevel: 'off',
				tools,
				messages: [...this.history],
			},
			getApiKey: () => apiKey,
			streamFn: this.deps.streamFn ?? localStreamFn(model, apiKey),
			identity: LOCAL_CLIENT_IDENTITY,
			transformContext: async (messages) => {
				const pruned = pruneToBudget(messages, budgetChars);
				trimmedThisTurn = pruned !== messages;
				sentChars = historyChars(withoutSystemMessages(pruned));
				const estimate = Math.round((fixedChars + sentChars) / CHARS_PER_TOKEN);
				emit({ type: 'context', status: status(estimate, trimmedThisTurn, pruned) });
				return pruned;
			},
			toolExecution: 'parallel',
			beforeToolCall: async ({ assistantMessage }) => {
				if (assistantMessage !== lastAssistant) {
					lastAssistant = assistantMessage;
					toolRounds++;
					repeatRounds = onlyRepeats(assistantMessage, seenCalls) ? repeatRounds + 1 : 0;
				}
				if ((limited && toolRounds > hardLimit) || repeatRounds >= REPEAT_ROUNDS_STOP) {
					runaway = true;
					agent.abort();
					return { block: true, reason: 'Stopped: too many tool calls.' };
				}
				if (limited && toolRounds > settings.maxToolRounds) {
					return { block: true, reason: 'Tool limit reached for this question. Answer now with what you have found.' };
				}
				if (repeatRounds >= REPEAT_ROUNDS_NUDGE) {
					return { block: true, reason: 'You already made these exact calls earlier in this question; their results are above. Try something different, or answer with what you have found.' };
				}
				return undefined;
			},
		});

		let answer = '';
		let textSinceTurnStart = false;
		let reportedUsage = false;
		agent.subscribe((event) => {
			switch (event.type) {
				case 'turn_start':
					textSinceTurnStart = false;
					break;
				case 'message_update': {
					const e = event.assistantMessageEvent;
					if (e.type === 'text_delta') {
						if (!textSinceTurnStart && answer.length > 0) {
							answer += '\n\n';
							emit({ type: 'text', delta: '\n\n' });
						}
						textSinceTurnStart = true;
						answer += e.delta;
						emit({ type: 'text', delta: e.delta });
					} else if (e.type === 'thinking_delta') {
						emit({ type: 'thinking', delta: e.delta });
					}
					break;
				}
				case 'message_end': {
					// The server's own count of the prompt it just read and the reply, when it sends one.
					const m = event.message as { role?: string; usage?: { input?: number; output?: number } };
					if (m.role === 'assistant' && m.usage?.input) {
						reportedUsage = true;
						emit({ type: 'context', status: status(m.usage.input + (m.usage.output ?? 0), trimmedThisTurn, agent.state.messages) });
					}
					break;
				}
				case 'tool_execution_start':
					emit({ type: 'tool_start', id: event.toolCallId, name: event.toolName, args: event.args });
					break;
				case 'tool_execution_end': {
					const result = event.result as { content?: Array<{ type: string; text?: string }> } | undefined;
					const content = result?.content ?? [];
					const resultText = content.map((c) => c.text ?? '').join('\n');
					emit({ type: 'tool_end', id: event.toolCallId, name: event.toolName, isError: event.isError, resultText });
					break;
				}
			}
		});

		const onAbort = () => agent.abort();
		signal?.addEventListener('abort', onAbort);
		this.running = agent;
		try {
			await agent.prompt(content);
			// A server that didn't report its context length says so when a request is too long. Learn it
			// from that, make room, and carry on from the same point instead of failing the question.
			for (let retry = 0; retry < MAX_OVERFLOW_RETRIES && resolved?.contextWindow === undefined; retry++) {
				if (signal?.aborted || !endedInOverflow(agent.state.messages)) break;
				const refused = budgetChars;
				const window = contextLimitFromError(agent.state.errorMessage ?? '');
				if (window !== undefined) {
					contextWindow = window;
					this.learnedContext = { key: contextKey, window };
				}
				budgetChars = Math.max(MIN_HISTORY_CHARS, Math.min(contextWindow === undefined ? Infinity : budgetFor(contextWindow), Math.floor(sentChars * OVERFLOW_SHRINK)));
				if (budgetChars >= refused) break;
				// Without the refused reply: the chat before this question, then this question and its tool calls.
				const failed = agent.state.messages.slice(0, -1);
				const lead = failed.filter((m) => m.role === 'system');
				const turn = withoutSystemMessages(failed).slice(this.history.length);
				const room = contextWindow ?? Math.floor((fixedChars + budgetChars) / CHARS_PER_TOKEN);
				await this.compactIfNeeded(model, historyChars(turn), budgetChars, room, emit, signal);
				// A new chat was started meanwhile.
				if (this.running !== agent) break;
				const next = [...lead, ...this.history, ...turn];
				// Nothing left to make shorter: the question itself is too long.
				if (historyChars(withoutSystemMessages(pruneToBudget(next, budgetChars))) >= sentChars) break;
				agent.state.messages = next;
				await agent.continue();
			}
		} finally {
			signal?.removeEventListener('abort', onAbort);
			if (this.running === agent) this.running = null;
		}

		if (runaway) {
			throw new ChatAgentError('The model kept calling tools without answering, so the request was stopped. Try rephrasing, or use a model with better tool support.');
		}
		if (signal?.aborted) {
			// Keep what was said so far so the conversation can continue.
			this.history = withoutSystemMessages(agent.state.messages);
			const err = new Error('Aborted');
			err.name = 'AbortError';
			throw err;
		}
		if (agent.state.errorMessage) {
			// Leave history as it was before this failed turn.
			if (endedInOverflow(agent.state.messages)) {
				const size = contextWindow === undefined ? 'context' : `${contextWindow.toLocaleString('en-US')}-token context`;
				throw new ChatAgentError(`This question, with the notes sent along with it, is too long for the model's ${size}. ` +
					'Load the model with a longer context in your local AI server, or close some notes or start a new chat, then try again.');
			}
			throw new ChatAgentError(agent.state.errorMessage);
		}
		this.history = withoutSystemMessages(agent.state.messages);
		// With the answer in: what the next question starts from. The server's count already has it.
		if (!reportedUsage) {
			const estimate = Math.round((fixedChars + historyChars(this.history)) / CHARS_PER_TOKEN);
			emit({ type: 'context', status: status(estimate, trimmedThisTurn, this.history) });
		}
		return answer;
	}
}
