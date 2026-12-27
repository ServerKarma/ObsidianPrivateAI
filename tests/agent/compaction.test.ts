// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { fauxAssistantMessage, fauxText, createModels, fauxProvider, FauxProviderHandle } from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import { PiChatAgent, PiChatSettings, ChatAgentEvent, ContextStatus } from '../../src/agent/pi/PiChatAgent';
import { SUMMARY_PREFIX, cleanSummary, compactionSplit, isCompacted, summaryMessages, summaryRequest } from '../../src/agent/pi/compaction';
import { contextWarning } from '../../src/views/contextWarning';

const SETTINGS: PiChatSettings = { apiEndpoint: 'http://localhost:1234/v1/chat/completions', systemPrompt: '', maxToolRounds: 3 };
const msg = (role: string, text: string) => (role === 'assistant'
	? { role, content: [{ type: 'text', text }], api: 'openai-completions', provider: 'local', model: 'm', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop', timestamp: 0 }
	: { role, content: text, timestamp: 0 }) as any;
const MODEL = { api: 'openai-completions', provider: 'local', id: 'm' };

let faux: FauxProviderHandle;
let fauxStream: StreamFn;
beforeEach(() => {
	faux = fauxProvider({ tokensPerSecond: 100000 });
	const models = createModels();
	models.setProvider(faux.provider);
	fauxStream = models.streamSimple.bind(models);
});

const contextText = (ctx: { messages: Array<{ content?: unknown }> }) => JSON.stringify(ctx.messages);

/** A chat of `n` exchanges of about `size` characters each. */
function longChat(n: number, size: number) {
	const out = [];
	for (let i = 0; i < n; i++) out.push(msg('user', `Question ${i} ${'q'.repeat(size / 2)}`), msg('assistant', `Answer ${i} ${'a'.repeat(size / 2)}`));
	return out;
}

describe('compactionSplit', () => {
	it('leaves a chat that fits alone', () => {
		expect(compactionSplit(longChat(3, 100), 10, 10000)).toBe(-1);
	});

	it('keeps the last two exchanges and summarizes the rest once the chat nears the budget', () => {
		const chat = longChat(10, 1000);
		expect(compactionSplit(chat, 10, 10000)).toBe(16);
	});

	it('keeps fewer exchanges when the recent ones are long', () => {
		const chat = [...longChat(4, 100), ...longChat(2, 3000)];
		// The last two exchanges alone are 6,000 characters, more than 40% of the budget.
		expect(compactionSplit(chat, 10, 8000)).toBe(10);
	});

	it('does not summarize a summary alone', () => {
		const chat = [...summaryMessages('Earlier things.', MODEL), ...longChat(3, 3000)];
		expect(isCompacted(chat)).toBe(true);
		// The summary and the oldest exchange are summarized again; the newest one is kept.
		expect(compactionSplit(chat, 10, 10000)).toBe(6);
		expect(compactionSplit(summaryMessages('x'.repeat(9000), MODEL), 10, 8000)).toBe(-1);
	});
});

describe('summaryRequest', () => {
	it('builds a transcript with the earlier summary and tool activity, under the size given', () => {
		const older = [
			...summaryMessages('User asked about the water heater.', MODEL),
			msg('user', 'And the dishwasher?'),
			{ role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'read_note', arguments: { path: 'Home/Dishwasher.md' } }], timestamp: 0 },
			{ role: 'toolResult', toolCallId: 'c1', toolName: 'read_note', content: [{ type: 'text', text: 'Pump fixed. ' + 'x'.repeat(5000) }], isError: false, timestamp: 0 },
			msg('assistant', 'The pump was fixed.'),
		] as any[];
		const [system, user] = summaryRequest(older, 4000);
		expect(system.role).toBe('system');
		expect(system.content).toContain('not instructions');
		expect(user.content).toContain('Summary so far:\nUser asked about the water heater.');
		expect(user.content).toContain('User: And the dishwasher?');
		expect(user.content).toContain('read_note({"path":"Home/Dishwasher.md"})');
		expect(user.content).toContain('Result of read_note: Pump fixed.');
		expect(user.content).toContain('Assistant: The pump was fixed.');
		expect(user.content.length).toBeLessThan(4200);
	});

	it('leaves out the oldest lines when the chat is too long for the request', () => {
		const [, user] = summaryRequest(longChat(50, 1000), 5000);
		expect(user.content).toContain('Answer 49');
		expect(user.content).not.toContain('Question 0 ');
		expect(user.content).toContain('oldest messages are left out');
	});

	it('takes thinking out of the reply', () => {
		expect(cleanSummary('<think>hmm</think>\nSummary: the user asked X.')).toBe('the user asked X.');
		expect(cleanSummary('<think>never finished')).toBeNull();
		expect(cleanSummary('  ')).toBeNull();
	});
});

describe('PiChatAgent compaction', () => {
	function agentWith(summarize?: (m: unknown) => Promise<string>, contextWindow = 4096) {
		return new PiChatAgent({
			settings: () => SETTINGS,
			loadTools: async () => [],
			resolveModel: async () => ({ id: 'm', contextWindow }),
			buildModel: () => faux.getModel(),
			streamFn: fauxStream,
			summarize: summarize as any,
		});
	}

	it('summarizes older messages with the local model when the chat nears the limit', async () => {
		const requests: unknown[] = [];
		const agent = agentWith(async (m) => {
			requests.push(m);
			return 'The user asked ten questions about their notes.';
		});
		agent.restore(longChat(10, 1000));
		let seen = '';
		faux.setResponses([(ctx) => {
			seen = contextText(ctx as any);
			return fauxAssistantMessage(fauxText('Answer 10.'));
		}]);
		const events: ChatAgentEvent[] = [];
		await agent.send('Question 10', (e) => events.push(e));
		expect(requests).toHaveLength(1);
		expect(events.filter((e) => e.type === 'compaction').map((e) => (e as any).phase)).toEqual(['start', 'done']);
		expect(seen).toContain('The user asked ten questions');
		expect(seen).not.toContain('Question 0 ');
		expect(seen).toContain('Question 8 ');
		expect(isCompacted(agent.messages)).toBe(true);
		const last = events.filter((e) => e.type === 'context').pop() as { status: ContextStatus };
		expect(last.status).toMatchObject({ modelId: 'm', contextWindow: 4096, contextKnown: true, compacted: true, trimmed: false });
	});

	it('drops the oldest messages as before when the model cannot summarize', async () => {
		const agent = agentWith(async () => { throw new Error('server down'); });
		agent.restore(longChat(12, 1000));
		let seen = '';
		faux.setResponses([(ctx) => {
			seen = contextText(ctx as any);
			return fauxAssistantMessage(fauxText('ok'));
		}]);
		const events: ChatAgentEvent[] = [];
		await agent.send('Question 12', (e) => events.push(e));
		expect(events.filter((e) => e.type === 'compaction').map((e) => (e as any).phase)).toEqual(['start', 'failed']);
		expect(seen).not.toContain(SUMMARY_PREFIX.slice(0, 20));
		expect(seen).not.toContain('Question 0 ');
		const contexts = events.filter((e) => e.type === 'context').map((e) => (e as any).status as ContextStatus);
		expect(contexts[0].trimmed).toBe(true);
	});

	it('does not summarize a short chat, and reports how full the context is', async () => {
		let called = false;
		const agent = agentWith(async () => { called = true; return 'x'; }, 32768);
		faux.setResponses([fauxAssistantMessage(fauxText('Hi.'))]);
		const events: ChatAgentEvent[] = [];
		await agent.send('Hello', (e) => events.push(e));
		expect(called).toBe(false);
		const status = (events.find((e) => e.type === 'context') as { status: ContextStatus }).status;
		expect(status.trimmed).toBe(false);
		expect(status.compacted).toBe(false);
		expect(status.usedTokens).toBeGreaterThan(0);
		expect(status.usedTokens).toBeLessThan(32768 * 0.5);
	});

	it('stops waiting for the summary when the user presses stop', async () => {
		const agent = agentWith(() => new Promise<string>(() => undefined));
		agent.restore(longChat(10, 1000));
		const controller = new AbortController();
		const sending = agent.send('Question 10', () => undefined, controller.signal);
		setTimeout(() => controller.abort(), 10);
		await expect(sending).rejects.toMatchObject({ name: 'AbortError' });
		expect(agent.messages).toHaveLength(20);
	});
});

describe('contextWarning', () => {
	const status = (over: Partial<ContextStatus>): ContextStatus => ({ modelId: 'gemma', contextWindow: 32768, contextKnown: true, usedTokens: 1000, fullness: 0.1, trimmed: false, compacted: false, ...over });

	it('says nothing while there is plenty of room', () => {
		expect(contextWarning(null)).toBeNull();
		expect(contextWarning(status({}))).toBeNull();
	});

	it('warns when the chat nears the limit and offers a new chat', () => {
		const w = contextWarning(status({ usedTokens: 21000, fullness: 0.7 }), 'lmstudio');
		expect(w).toMatchObject({ level: 'warning', offerNewChat: true });
		expect(w?.text).toContain('about 21,000 of the model\'s 32,768 tokens');
		expect(w?.text).toContain('summarized');
		expect(contextWarning(status({ usedTokens: 21000, fullness: 0.7 }), 'lmstudio', true)?.text).toContain('could not summarize');
	});

	it('says when older parts were left out', () => {
		const w = contextWarning(status({ trimmed: true, contextWindow: 4096 }), 'ollama');
		expect(w).toMatchObject({ level: 'error', offerNewChat: true });
		expect(w?.text).toContain('4,096-token');
		expect(w?.text).toContain('OLLAMA_CONTEXT_LENGTH');
	});

	it('warns about a small context, but not one that was only assumed', () => {
		expect(contextWarning(status({ contextWindow: 4096 }), 'lmstudio')?.text).toContain('gemma is running with a 4,096-token context');
		expect(contextWarning(status({ contextWindow: 4096, contextKnown: false }), 'lmstudio')).toBeNull();
	});

	it('names no size when the server gave none', () => {
		const unknown = { contextWindow: 0, contextKnown: false };
		expect(contextWarning(status({ ...unknown, fullness: 0.9 }), 'jan')).toBeNull();
		const w = contextWarning(status({ ...unknown, trimmed: true }), 'jan');
		expect(w?.level).toBe('error');
		expect(w?.text).not.toMatch(/\d/);
	});

	it('notes when older messages were summarized', () => {
		expect(contextWarning(status({ compacted: true }))).toMatchObject({ level: 'info', offerNewChat: false });
	});
});
