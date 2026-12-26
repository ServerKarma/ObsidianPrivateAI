// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentMessage, AgentTool } from '@earendil-works/pi-agent-core';
import { ChatAgentEvent, ContextStatus, PiChatAgent } from '../../src/agent/pi/PiChatAgent';
import { contextLimitFromError } from '../../src/agent/pi/contextOverflow';

/**
 * A server like Jan: it never reports the model's context length, and refuses a request that is
 * too long with llama.cpp's error. Tokens are counted as a third of the message characters.
 */
let server: http.Server;
let endpoint = '';
let limit = 32768;
let nameLimit = true;
let requests: Array<{ tokens: number; ok: boolean; text: string }> = [];
let respond: (body: any) => object;

beforeEach(async () => {
	limit = 32768;
	nameLimit = true;
	requests = [];
	respond = () => ({ content: 'ok' });
	server = http.createServer((req, res) => {
		let raw = '';
		req.on('data', (c) => (raw += c));
		req.on('end', () => {
			const body = JSON.parse(raw);
			const text = JSON.stringify(body.messages);
			const tokens = Math.ceil(text.length / 3);
			const ok = tokens < limit;
			requests.push({ tokens, ok, text });
			if (!ok) {
				res.writeHead(400, { 'Content-Type': 'application/json' });
				const message = nameLimit
					? `request (${tokens} tokens) exceeds the available context size (${limit} tokens), try increasing it`
					: 'the request exceeds the available context size, try increasing it';
				res.end(JSON.stringify({ error: { code: 400, message, type: 'exceed_context_size_error' } }));
				return;
			}
			const delta = respond(body);
			const chunk = (d: object, finish: string | null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta: d, finish_reason: finish }] })}\n\n`;
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			res.end(chunk(delta, null) + chunk({}, 'tool_calls' in delta ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`;
});

afterEach(async () => {
	await new Promise<void>((r) => server.close(() => r()));
});

const readNote: AgentTool = {
	name: 'read_note', label: 'Read', description: 'Reads a note.', parameters: { type: 'object', properties: { path: { type: 'string' } } } as AgentTool['parameters'],
	execute: async () => ({ content: [{ type: 'text', text: 'n'.repeat(6000) }], details: undefined }),
};

function makeAgent(summarize?: () => Promise<string>, tools: AgentTool[] = []) {
	return new PiChatAgent({
		settings: () => ({ apiEndpoint: endpoint, model: 'm', systemPrompt: '', maxToolRounds: 0 }),
		loadTools: async () => tools,
		resolveModel: async () => ({ id: 'm' }),
		summarize,
	});
}

function chat(exchanges: number, chars: number): AgentMessage[] {
	return Array.from({ length: exchanges }, (_, i) => [
		{ role: 'user', content: [{ type: 'text', text: `Question ${i} ` }], timestamp: 1 },
		{
			role: 'assistant', content: [{ type: 'text', text: `Answer ${i} ${'x'.repeat(chars)}` }], api: 'openai-completions', provider: 'local', model: 'm', stopReason: 'stop', timestamp: 1,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		},
	]).flat() as AgentMessage[];
}

const statuses = (events: ChatAgentEvent[]): ContextStatus[] => events.flatMap((e) => (e.type === 'context' ? [e.status] : []));

describe('a server that does not report its context length (issue #131)', () => {
	it('sends a chat past 8k tokens whole, without summarizing or a context notice', async () => {
		let summarized = false;
		const agent = makeAgent(async () => { summarized = true; return 's'; });
		agent.restore(chat(10, 4500));
		const events: ChatAgentEvent[] = [];
		await agent.send('Next', (e) => events.push(e));
		expect(requests).toHaveLength(1);
		expect(requests[0].tokens).toBeGreaterThan(8192);
		expect(requests[0].text).toContain('Question 0 ');
		expect(summarized).toBe(false);
		for (const s of statuses(events)) expect(s).toMatchObject({ contextKnown: false, trimmed: false, fullness: 0 });
	});

	it('learns the real limit when a chat is refused, summarizes, and still answers', async () => {
		limit = 8192;
		const agent = makeAgent(async () => 'Ten questions were asked.');
		agent.restore(chat(10, 4500));
		const events: ChatAgentEvent[] = [];
		expect(await agent.send('Next', (e) => events.push(e))).toBe('ok');
		expect(requests.map((r) => r.ok)).toEqual([false, true]);
		expect(requests[1].text).toContain('Ten questions were asked.');
		expect(requests[1].text).toContain('Next');
		expect(statuses(events).pop()).toMatchObject({ contextWindow: 8192, contextKnown: true, compacted: true });
		// The next question starts from the learned limit instead of being refused again.
		await agent.send('And then?', () => undefined);
		expect(requests.map((r) => r.ok)).toEqual([false, true, true]);
	});

	it('forgets the learned limit with the chat, as the model may be reloaded with a longer context', async () => {
		limit = 8192;
		const agent = makeAgent(async () => 's');
		agent.restore(chat(10, 4500));
		await agent.send('Next', () => undefined);
		limit = 32768;
		agent.restore(chat(10, 4500));
		await agent.send('Next', () => undefined);
		expect(requests.map((r) => r.ok)).toEqual([false, true, true]);
		expect(requests[2].text).toContain('Question 0 ');
	});

	it('drops the oldest messages when the error names no limit and nothing can summarize', async () => {
		limit = 8192;
		nameLimit = false;
		const agent = makeAgent();
		agent.restore(chat(10, 4500));
		const events: ChatAgentEvent[] = [];
		expect(await agent.send('Next', (e) => events.push(e))).toBe('ok');
		expect(requests[requests.length - 1].text).not.toContain('Question 0 ');
		expect(statuses(events).pop()).toMatchObject({ contextKnown: false, trimmed: true });
	});

	it('carries on a long research run from where it was refused', async () => {
		limit = 12000;
		let reads = 0;
		respond = () => (reads < 8
			? { tool_calls: [{ index: 0, id: `call_${++reads}`, type: 'function', function: { name: 'read_note', arguments: `{"path":"${reads}.md"}` } }] }
			: { content: 'done' });
		const agent = makeAgent(undefined, [readNote]);
		expect(await agent.send('Research', () => undefined)).toBe('done');
		expect(reads).toBe(8);
		expect(requests.filter((r) => !r.ok).length).toBeGreaterThan(0);
	});

	it('explains a single question that can not fit, without sending it over and over', async () => {
		limit = 4096;
		const agent = makeAgent();
		await expect(agent.send('y'.repeat(30000), () => undefined)).rejects.toThrow(/4,096-token context/);
		expect(requests).toHaveLength(1);
		expect(agent.messages).toHaveLength(0);
	});
});

describe('contextLimitFromError', () => {
	it.each([
		['400 request (9120 tokens) exceeds the available context size (8192 tokens), try increasing it', 8192],
		['The number of tokens to keep from the initial prompt is greater than the context length (n_keep: 9120>= n_ctx: 4096).', 4096],
		["This model's maximum context length is 32768 tokens. However, you requested 40000 tokens", 32768],
		["Input length (265330) exceeds model's maximum context length (262,144).", 262144],
		['the request exceeds the available context size, try increasing it', undefined],
	])('%s', (message, expected) => {
		expect(contextLimitFromError(message)).toBe(expected);
	});
});
