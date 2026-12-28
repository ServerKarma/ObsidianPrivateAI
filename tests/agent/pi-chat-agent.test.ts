// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall, createModels, fauxProvider, FauxProviderHandle } from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { PiChatAgent, PiChatSettings, ChatAgentEvent, baseUrlFromEndpoint, buildLocalModel, FALLBACK_CONTEXT_WINDOW, NO_TOOL_ROUND_LIMIT } from '../../src/agent/pi/PiChatAgent';
import { pruneToBudget, SHORTENED_RESULT_NOTE } from '../../src/agent/pi/contextBudget';
import { loadMcpTools } from '../../src/agent/pi/mcpTools';
import { createVaultTools, ChangeRequest } from '../../src/agent/tools/vaultTools';
import { createVaultMcpServer } from '../../src/agent/mcp/vaultMcpServer';
import { connectInProcess } from '../../src/agent/mcp/inProcessClient';
import { VaultSearch } from '../../src/agent/search/VaultSearch';
import { InMemoryVault } from '../mocks/InMemoryVault';

const SETTINGS: PiChatSettings = {
	apiEndpoint: 'http://localhost:1234/v1/chat/completions',
	systemPrompt: 'Keep answers short.',
	maxToolRounds: 3,
};

let faux: FauxProviderHandle;
let fauxStream: StreamFn;
let client: Client;
let vault: InMemoryVault;
let approve = true;
let asked: ChangeRequest[] = [];
const confirm = async (r: ChangeRequest) => {
	asked.push(r);
	return approve;
};

beforeEach(async () => {
	approve = true;
	asked = [];
	faux = fauxProvider({ tokensPerSecond: 100000 });
	const fauxModels = createModels();
	fauxModels.setProvider(faux.provider);
	fauxStream = fauxModels.streamSimple.bind(fauxModels);
	vault = new InMemoryVault({
		'Home/Water Heater Replacement.md': 'Replaced the water heater on 2024-03-15 for $1,850.',
		'Home/Dishwasher.md': 'Dishwasher pump fixed.',
	});
	const search = new VaultSearch(vault);
	client = await connectInProcess(createVaultMcpServer(createVaultTools({ vault, search, confirm: (r) => confirm(r) }), { version: 't', allowWrites: () => true }));
});

afterEach(async () => {
	await client.close();
});

function makeAgent(overrides: Partial<PiChatSettings> = {}) {
	return new PiChatAgent({
		settings: () => ({ ...SETTINGS, ...overrides }),
		loadTools: () => loadMcpTools(client),
		resolveModel: async () => ({ id: 'loaded-model' }),
		buildModel: () => faux.getModel(),
		streamFn: fauxStream,
		now: () => new Date('2026-11-19T12:00:00Z'),
	});
}

const toolResultsIn = (context: { messages: Array<{ role: string; toolName?: string; content?: unknown }> }) =>
	context.messages.filter((m) => m.role === 'toolResult');

describe('PiChatAgent (Pi harness over the built-in MCP server)', () => {
	it('searches, reads and answers through MCP tools', async () => {
		let systemPrompt = '';
		let toolNames: string[] = [];
		faux.setResponses([
			(context) => {
				const system = context.messages[0] as { role: string; content: string; toolsAdded?: Array<{ name: string }> };
				expect(system.role).toBe('system');
				systemPrompt = system.content;
				toolNames = (system.toolsAdded ?? []).map((t) => t.name);
				return fauxAssistantMessage([fauxThinking('I should search.'), fauxToolCall('search_notes', { query: 'water heater' })], { stopReason: 'toolUse' });
			},
			(context) => {
				const results = toolResultsIn(context as any);
				expect(JSON.stringify(results[0].content)).toContain('Home/Water Heater Replacement.md');
				return fauxAssistantMessage([fauxToolCall('read_note', { path: 'Home/Water Heater Replacement.md' })], { stopReason: 'toolUse' });
			},
			(context) => {
				expect(JSON.stringify(toolResultsIn(context as any)[1].content)).toContain('2024-03-15');
				return fauxAssistantMessage(fauxText('You replaced it on 2024-03-15 ([[Water Heater Replacement]]).'));
			},
		]);

		const events: ChatAgentEvent[] = [];
		const answer = await makeAgent().send('When did I replace the water heater?', (e) => events.push(e));

		expect(answer).toBe('You replaced it on 2024-03-15 ([[Water Heater Replacement]]).');
		expect(toolNames).toContain('search_notes');
		expect(toolNames).toContain('delete_note');
		expect(systemPrompt).toContain('search_notes');
		expect(systemPrompt).toContain('Keep answers short.');
		expect(systemPrompt).toContain('2026-11-19');
		expect(events.filter((e) => e.type === 'tool_start').map((e) => (e as any).name)).toEqual(['search_notes', 'read_note']);
		expect(events.some((e) => e.type === 'thinking')).toBe(true);
		expect(events.filter((e) => e.type === 'text').map((e) => (e as any).delta).join('')).toBe(answer);
	});

	it('keeps the conversation between turns and forgets it on reset', async () => {
		const agent = makeAgent();
		faux.setResponses([fauxAssistantMessage(fauxText('Hi Gabe.'))]);
		await agent.send('My name is Gabe', () => undefined);
		let seen = 0;
		faux.setResponses([(context) => {
			seen = context.messages.length;
			return fauxAssistantMessage(fauxText('Your name is Gabe.'));
		}]);
		await agent.send('What is my name?', () => undefined);
		// The system message, then the first exchange, then the new question.
		expect(seen).toBe(4);
		expect(agent.messages.some((m) => m.role === 'system')).toBe(false);
		agent.reset();
		expect(agent.messages).toHaveLength(0);
	});

	it('continues a restored (saved) conversation, which survives a JSON round trip', async () => {
		const first = makeAgent();
		faux.setResponses([fauxAssistantMessage(fauxText('Hi Gabe.'))]);
		await first.send('My name is Gabe', () => undefined);
		const saved = JSON.parse(JSON.stringify(first.messages));

		const resumed = makeAgent();
		resumed.restore(saved);
		let seen = '';
		faux.setResponses([(context) => {
			seen = JSON.stringify(context.messages);
			return fauxAssistantMessage(fauxText('Your name is Gabe.'));
		}]);
		await resumed.send('What is my name?', () => undefined);
		expect(seen).toContain('My name is Gabe');
		expect(resumed.messages).toHaveLength(4);
	});

	it('runs without tools when asked (context mode "None")', async () => {
		let toolCount = -1;
		faux.setResponses([(context) => {
			toolCount = ((context.messages[0] as { toolsAdded?: unknown[] }).toolsAdded ?? []).length;
			return fauxAssistantMessage(fauxText('ok'));
		}]);
		await makeAgent().send('hello', () => undefined, undefined, { useTools: false });
		expect(toolCount).toBe(0);
	});

	it('puts supplied context ahead of the question', async () => {
		let userText = '';
		faux.setResponses([(context) => {
			userText = JSON.stringify(context.messages.find((m) => m.role === 'user'));
			return fauxAssistantMessage(fauxText('ok'));
		}]);
		await makeAgent().send('Summarize this', () => undefined, undefined, { context: 'NOTE: Dishwasher pump fixed.' });
		expect(userText).toContain('NOTE: Dishwasher pump fixed.');
		expect(userText).toContain('User question: Summarize this');
	});

	it('blocks tools after the round limit so the model must answer', async () => {
		const loop = () => fauxAssistantMessage([fauxToolCall('list_notes', {})], { stopReason: 'toolUse' });
		let lastResult = '';
		faux.setResponses([loop, loop, (ctx) => {
			lastResult = JSON.stringify(toolResultsIn(ctx as any).pop());
			return fauxAssistantMessage(fauxText('Done.'));
		}]);
		const answer = await makeAgent({ maxToolRounds: 1 }).send('loop', () => undefined);
		expect(answer).toBe('Done.');
		expect(lastResult).toContain('Tool limit reached');
	});

	it('stops a model that never stops calling tools', async () => {
		const loop = () => fauxAssistantMessage([fauxToolCall('list_notes', {})], { stopReason: 'toolUse' });
		faux.setResponses(Array.from({ length: 10 }, () => loop));
		await expect(makeAgent({ maxToolRounds: 1 }).send('loop forever', () => undefined)).rejects.toThrow(/kept calling tools/);
	});

	it('runs a long research task with no round limit', async () => {
		const rounds = 40;
		let blocked = 0;
		faux.setResponses([
			...Array.from({ length: rounds }, (_, i) => (ctx: unknown) => {
				blocked += toolResultsIn(ctx as any).filter((r: any) => r.isError).length;
				return fauxAssistantMessage([fauxToolCall('grep_notes', { pattern: `term${i}` })], { stopReason: 'toolUse' });
			}),
			() => fauxAssistantMessage(fauxText('Researched it all.')),
		]);
		const ends: string[] = [];
		const answer = await makeAgent({ maxToolRounds: NO_TOOL_ROUND_LIMIT }).send('research everything', (e) => {
			if (e.type === 'tool_end') ends.push(e.name);
		});
		expect(answer).toBe('Researched it all.');
		expect(ends).toHaveLength(rounds);
		expect(blocked).toBe(0);
	});

	it('nudges, then stops, a model that only repeats calls it already made', async () => {
		const same = () => fauxAssistantMessage([fauxToolCall('search_notes', { query: 'heater' })], { stopReason: 'toolUse' });
		let nudge = '';
		faux.setResponses([same, same, same, same, (ctx) => {
			nudge = JSON.stringify(toolResultsIn(ctx as any).pop());
			return same();
		}, same, same, same]);
		await expect(makeAgent({ maxToolRounds: NO_TOOL_ROUND_LIMIT }).send('loop', () => undefined)).rejects.toThrow(/kept calling tools/);
		expect(nudge).toContain('already made these exact calls');
	});

	it('lets a model read a note again after changing it', async () => {
		const read = () => fauxAssistantMessage([fauxToolCall('read_note', { path: 'Home/Dishwasher.md' })], { stopReason: 'toolUse' });
		const edit = (n: number) => () => fauxAssistantMessage([fauxToolCall('edit_note', { path: 'Home/Dishwasher.md', old_text: n === 0 ? 'fixed' : `fixed${n - 1}`, new_text: `fixed${n}` })], { stopReason: 'toolUse' });
		faux.setResponses([read, edit(0), read, edit(1), read, edit(2), read, () => fauxAssistantMessage(fauxText('Done.'))]);
		expect(await makeAgent({ maxToolRounds: NO_TOOL_ROUND_LIMIT }).send('edit', () => undefined)).toBe('Done.');
	});

	it('keeps a long run inside the context window by shortening old tool results', async () => {
		vault = new InMemoryVault(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Research/Note ${i}.md`, `Finding ${i}: ${'detail '.repeat(400)}`])));
		const search = new VaultSearch(vault);
		await client.close();
		client = await connectInProcess(createVaultMcpServer(createVaultTools({ vault, search, confirm }), { version: 't', allowWrites: () => true }));
		const sizes: number[] = [];
		const size = (ctx: any) => JSON.stringify(ctx.messages.filter((m: any) => m.role !== 'system')).length;
		faux.setResponses([
			...Array.from({ length: 30 }, (_, i) => (ctx: unknown) => {
				sizes.push(size(ctx));
				return fauxAssistantMessage([fauxText(`Note ${i} has finding ${i}.`), fauxToolCall('read_note', { path: `Research/Note ${i}.md` })], { stopReason: 'toolUse' });
			}),
			(ctx: any) => {
				sizes.push(size(ctx));
				const results = toolResultsIn(ctx);
				expect(results).toHaveLength(30);
				expect(JSON.stringify(results[0])).toContain(SHORTENED_RESULT_NOTE.slice(0, 30));
				expect(JSON.stringify(results[29])).toContain('Finding 29');
				// The model's own notes on what it found are all still there.
				expect(JSON.stringify(ctx.messages)).toContain('Note 0 has finding 0.');
				return fauxAssistantMessage(fauxText('Summary.'));
			},
		]);
		const agent = new PiChatAgent({
			settings: () => ({ ...SETTINGS, maxToolRounds: NO_TOOL_ROUND_LIMIT }),
			loadTools: () => loadMcpTools(client),
			resolveModel: async () => ({ id: 'm', contextWindow: 16384 }),
			buildModel: () => faux.getModel(),
			streamFn: fauxStream,
		});
		expect(await agent.send('Summarize all my research notes', () => undefined)).toMatch(/Summary\.$/);
		// 16k tokens * 0.75 * 3 chars ≈ 37k characters of text; JSON adds some overhead.
		expect(Math.max(...sizes)).toBeLessThan(60000);
	});

	it('returns tool errors to the model instead of failing the turn', async () => {
		let errorText = '';
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall('read_note', { path: 'Nope.md' })], { stopReason: 'toolUse' }),
			(ctx) => {
				const r = toolResultsIn(ctx as any)[0] as any;
				errorText = r.isError ? JSON.stringify(r.content) : '';
				return fauxAssistantMessage(fauxText('That note does not exist.'));
			},
		]);
		const answer = await makeAgent().send('read Nope', () => undefined);
		expect(answer).toBe('That note does not exist.');
		expect(errorText).toContain('Note not found');
	});

	it('edits the vault when the model asks to', async () => {
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall('create_note', { path: 'Todo', content: '- call plumber' })], { stopReason: 'toolUse' }),
			fauxAssistantMessage(fauxText('Created Todo.md.')),
		]);
		await makeAgent().send('Make a todo note', () => undefined);
		expect(asked).toEqual([expect.objectContaining({ action: 'create', path: 'Todo.md', content: '- call plumber' })]);
		expect(await vault.read('Todo.md')).toBe('- call plumber');
	});

	it('changes nothing when the user denies the change, and tells the model', async () => {
		approve = false;
		let toolResult = '';
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall('delete_note', { path: 'Home/Dishwasher.md' })], { stopReason: 'toolUse' }),
			(ctx) => {
				toolResult = JSON.stringify(toolResultsIn(ctx as any)[0]);
				return fauxAssistantMessage(fauxText('OK, I left it.'));
			},
		]);
		await makeAgent().send('Delete the dishwasher note', () => undefined);
		expect(asked).toHaveLength(1);
		expect(toolResult).toContain('declined');
		expect(vault.getFile('Home/Dishwasher.md')).not.toBeNull();
		expect(vault.trashed).toEqual([]);
	});

	it('surfaces provider errors and leaves history unchanged', async () => {
		const agent = makeAgent();
		faux.setResponses([fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Connection refused' })]);
		await expect(agent.send('hi', () => undefined)).rejects.toThrow('Connection refused');
		expect(agent.messages).toHaveLength(0);
	});

	it('fails clearly when no model is available', async () => {
		const agent = new PiChatAgent({ settings: () => SETTINGS, loadTools: async () => [], resolveModel: async () => undefined });
		await expect(agent.send('hi', () => undefined)).rejects.toThrow(/No model is loaded/);
	});

	it('stops on abort', async () => {
		const controller = new AbortController();
		faux.setResponses([() => {
			controller.abort();
			return fauxAssistantMessage(fauxText('partial'));
		}]);
		await expect(makeAgent().send('hi', () => undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
	});
});

describe('local model config', () => {
	it('targets the OpenAI-compatible base URL with local-server compat flags', () => {
		expect(baseUrlFromEndpoint('http://localhost:1234/v1/chat/completions')).toBe('http://localhost:1234/v1');
		expect(baseUrlFromEndpoint('http://host:8080/v1/')).toBe('http://host:8080/v1');
		const model = buildLocalModel(SETTINGS, 'qwen3-8b');
		expect(model).toMatchObject({ id: 'qwen3-8b', api: 'openai-completions', baseUrl: 'http://localhost:1234/v1' });
		expect(model.compat).toMatchObject({ supportsDeveloperRole: false, supportsStore: false, maxTokensField: 'max_tokens' });
	});

	it('uses the context window LM Studio reports and leaves the reply length to the model', () => {
		expect(buildLocalModel(SETTINGS, 'm', 32768)).toMatchObject({ contextWindow: 32768, maxTokens: 0 });
		expect(buildLocalModel(SETTINGS, 'm')).toMatchObject({ contextWindow: FALLBACK_CONTEXT_WINDOW });
	});

	it('passes the reported context window to the model and sends no reply cap or temperature', async () => {
		const seen: number[] = [];
		const sent: Array<{ maxTokens?: number; temperature?: number } | undefined> = [];
		const agent = new PiChatAgent({
			settings: () => SETTINGS,
			loadTools: async () => [],
			resolveModel: async () => ({ id: 'loaded-model', contextWindow: 8192 }),
			streamFn: fauxStream,
			buildModel: (_s, _id, contextWindow) => {
				seen.push(contextWindow);
				return faux.getModel();
			},
		});
		faux.setResponses([(_ctx: unknown, opts?: { maxTokens?: number; temperature?: number }) => {
			sent.push(opts);
			return fauxAssistantMessage(fauxText('ok'));
		}]);
		await agent.send('hi', () => undefined);
		expect(seen).toEqual([8192]);
		expect(sent[0]?.temperature).toBeUndefined();
	});

	it('prunes whole old exchanges to fit the context budget', () => {
		const msg = (role: string, text: string) => ({ role, content: text, timestamp: 0 }) as any;
		const history = [msg('user', 'a'.repeat(50)), msg('assistant', 'b'.repeat(50)), msg('user', 'c'.repeat(10)), msg('assistant', 'd'.repeat(10))];
		expect(pruneToBudget(history, 1000)).toHaveLength(4);
		expect(pruneToBudget(history, 30)).toEqual(history.slice(2));
		expect(pruneToBudget(history.slice(2), 5)).toHaveLength(2);
		const system = msg('system', 'prompt');
		expect(pruneToBudget([system, ...history], 30)).toEqual([system, ...history.slice(2)]);
	});

	it('shortens the oldest tool results when one long exchange outgrows the budget', () => {
		const result = (i: number) => ({ role: 'toolResult', toolCallId: `c${i}`, toolName: 'read_note', content: [{ type: 'text', text: `R${i} ${'x'.repeat(2000)}` }], isError: false, timestamp: 0 }) as any;
		const call = (i: number) => ({ role: 'assistant', content: [{ type: 'text', text: `found ${i}` }, { type: 'toolCall', id: `c${i}`, name: 'read_note', arguments: {} }], timestamp: 0 }) as any;
		const exchange = [{ role: 'user', content: 'research', timestamp: 0 } as any];
		for (let i = 0; i < 10; i++) exchange.push(call(i), result(i));
		const pruned = pruneToBudget(exchange, 13000);
		expect(pruned).toHaveLength(exchange.length);
		const texts = pruned.filter((m: any) => m.role === 'toolResult').map((m: any) => m.content[0].text as string);
		expect(texts[0]).toContain(SHORTENED_RESULT_NOTE);
		expect(texts[0].startsWith('R0 ')).toBe(true);
		expect(texts.slice(-4).every((t: string) => !t.includes(SHORTENED_RESULT_NOTE))).toBe(true);
		expect(pruned.filter((m: any) => m.role === 'assistant')).toEqual(exchange.filter((m: any) => m.role === 'assistant'));
		expect(exchange[2].content[0].text).not.toContain(SHORTENED_RESULT_NOTE);
	});
});
