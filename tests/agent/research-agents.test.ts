// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, FauxProviderHandle } from '@earendil-works/pi-ai';
import type { StreamFn } from '@earendil-works/pi-agent-core';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ChatAgentEvent, PiChatAgent } from '../../src/agent/pi/PiChatAgent';
import { MAX_RESEARCH_AGENTS, RESEARCH_CONCURRENCY, RESEARCH_TOOLS, RESEARCH_TOOL_ROUNDS, clipResult, researchQuestions } from '../../src/agent/pi/researchAgents';
import { describeResearch, describeToolCall, summarizeToolResult } from '../../src/agent/pi/toolActivity';
import { loadMcpTools } from '../../src/agent/pi/mcpTools';
import { createVaultTools } from '../../src/agent/tools/vaultTools';
import { createVaultMcpServer } from '../../src/agent/mcp/vaultMcpServer';
import { connectInProcess } from '../../src/agent/mcp/inProcessClient';
import { VaultSearch } from '../../src/agent/search/VaultSearch';
import { InMemoryVault } from '../mocks/InMemoryVault';

const FILLER = 'Filler that must stay out of the chat. '.repeat(100);

let faux: FauxProviderHandle;
let stream: StreamFn;
let client: Client;
let changes = 0;

beforeEach(async () => {
	changes = 0;
	faux = fauxProvider({ tokensPerSecond: 100000 });
	const models = createModels();
	models.setProvider(faux.provider);
	stream = models.streamSimple.bind(models);
	const vault = new InMemoryVault({
		'Home/Water Heater.md': `Replaced the water heater on 2024-03-15.\n${FILLER}`,
		'Home/Dishwasher.md': `Dishwasher pump fixed in 2023.\n${FILLER}`,
		'Home/Roof.md': `Roof inspected in 2022.\n${FILLER}`,
	});
	const confirm = async () => {
		changes++;
		return true;
	};
	client = await connectInProcess(createVaultMcpServer(createVaultTools({ vault, search: new VaultSearch(vault), confirm }), { version: 't', allowWrites: () => true }));
});

afterEach(async () => {
	await client.close();
});

type Ctx = { messages: Array<{ role: string; content?: unknown; isError?: boolean; toolsAdded?: Array<{ name: string }> }> };
const systemOf = (ctx: Ctx) => String(ctx.messages[0].content);
const isResearcher = (ctx: Ctx) => systemOf(ctx).startsWith('You are a research agent');
const results = (ctx: Ctx) => ctx.messages.filter((m) => m.role === 'toolResult');
const asked = (ctx: Ctx) => JSON.stringify(ctx.messages.find((m) => m.role === 'user')?.content);
const call = (name: string, args: Record<string, unknown>) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
const say = (text: string) => fauxAssistantMessage(fauxText(text));

type Reply = ReturnType<typeof say> | Promise<ReturnType<typeof say>>;

/** Agents run side by side, so replies depend on who is asking, not on the order of requests. */
function script(chat: (ctx: Ctx) => Reply, researcher: (ctx: Ctx) => Reply): Ctx[] {
	const seen: Ctx[] = [];
	const respond = (ctx: unknown) => {
		// A copy: Pi goes on adding to the same list.
		const c = ctx as Ctx;
		seen.push({ messages: [...c.messages] });
		return isResearcher(c) ? researcher(c) : chat(c);
	};
	faux.setResponses(Array.from({ length: 80 }, () => respond) as never);
	return seen;
}

function makeAgent(contextWindow?: number) {
	return new PiChatAgent({
		settings: () => ({ apiEndpoint: 'http://localhost:1234/v1/chat/completions', systemPrompt: '', maxToolRounds: 5 }),
		loadTools: () => loadMcpTools(client),
		resolveModel: async () => ({ id: 'm', contextWindow }),
		buildModel: () => faux.getModel(),
		streamFn: stream,
	});
}

/** A chat that sends out these questions, then answers. */
const chatAsking = (questions: unknown) => (ctx: Ctx) => (results(ctx).length === 0 ? call('research_vault', { questions }) : say('Answer.'));
const researchEvents = (events: ChatAgentEvent[]) => events.filter((e) => e.type === 'research');

describe('research agents', () => {
	it('bring back reports, and keep the notes they read out of the chat', async () => {
		const note = (ctx: Ctx) => (asked(ctx).includes('heater') ? 'Home/Water Heater.md' : 'Home/Dishwasher.md');
		const seen = script(chatAsking(['When was the heater replaced?', 'When was the dishwasher fixed?']), (ctx) => {
			if (results(ctx).length === 0) return call('search_notes', { query: asked(ctx) });
			if (results(ctx).length === 1) return call('read_note', { path: note(ctx) });
			expect(JSON.stringify(results(ctx)[1])).toContain('Filler');
			return say(`<think>hm</think>- ${note(ctx)}: found it`);
		});
		const events: ChatAgentEvent[] = [];
		const agent = makeAgent();
		expect(await agent.send('What was fixed at home?', (e) => events.push(e))).toBe('Answer.');

		const kept = JSON.stringify(agent.messages);
		expect(kept).toContain('## Report 1: When was the heater replaced?\\n- Home/Water Heater.md: found it');
		expect(kept).toContain('## Report 2: When was the dishwasher fixed?\\n- Home/Dishwasher.md: found it');
		expect(kept).not.toContain('Filler');
		// The user's question, one call, one result, one answer.
		expect(agent.messages).toHaveLength(4);
		// The researchers can't see the conversation either.
		expect(seen.filter(isResearcher).every((c) => !JSON.stringify(c.messages).includes('What was fixed at home?'))).toBe(true);

		const ends = researchEvents(events).filter((e) => e.phase === 'end');
		expect(ends.flatMap((e) => e.sources).sort()).toEqual(['Home/Dishwasher.md', 'Home/Water Heater.md']);
		expect(events.filter((e) => e.type === 'tool_start')).toHaveLength(1);
	});

	it('get only read-only tools, and cannot change the vault even when they try', async () => {
		let tools: string[] = [];
		let refused = '';
		script(chatAsking(['heater?']), (ctx) => {
			tools = (ctx.messages[0].toolsAdded ?? []).map((t) => t.name);
			if (results(ctx).length === 0) return call('delete_note', { path: 'Home/Roof.md' });
			refused = JSON.stringify(results(ctx)[0]);
			return say('gone');
		});
		await makeAgent().send('q', () => undefined);
		expect(tools.sort()).toEqual([...RESEARCH_TOOLS].sort());
		expect(refused).toContain('"isError":true');
		expect(changes).toBe(0);
	});

	it(`run at most ${RESEARCH_CONCURRENCY} at a time`, async () => {
		let active = 0;
		let most = 0;
		script(chatAsking(['a?', 'b?', 'c?', 'd?', 'e?']), async (ctx) => {
			if (results(ctx).length > 0) {
				active--;
				return say('- nothing');
			}
			active++;
			most = Math.max(most, active);
			await new Promise((r) => setTimeout(r, 20));
			return call('search_notes', { query: 'roof' });
		});
		const events: ChatAgentEvent[] = [];
		await makeAgent().send('q', (e) => events.push(e));
		expect(most).toBe(RESEARCH_CONCURRENCY);
		expect(researchEvents(events).filter((e) => e.phase === 'end' && e.ok)).toHaveLength(MAX_RESEARCH_AGENTS);
	});

	it('are told to report at the round limit, and stopped if they never do', async () => {
		let n = 0;
		let told = '';
		script(chatAsking(['heater?']), (ctx) => {
			const last = results(ctx).pop();
			if (last?.isError) told = JSON.stringify(last);
			return told ? say('- Home/Roof.md: seen') : call('grep_notes', { pattern: `x${n++}` });
		});
		await makeAgent().send('q', () => undefined);
		expect(n).toBe(RESEARCH_TOOL_ROUNDS + 1);
		expect(told).toContain('Write your report now');

		script(chatAsking(['heater?']), () => call('grep_notes', { pattern: `x${n++}` }));
		const agent = makeAgent();
		expect(await agent.send('q', () => undefined)).toBe('Answer.');
		expect(JSON.stringify(agent.messages)).toContain('kept searching without reporting');
	});

	it('that fail, or answer without searching, do not fail the question', async () => {
		script(chatAsking(['broken?', 'guess?']), (ctx) => asked(ctx).includes('broken')
			? fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Connection refused' })
			: say('It was 1999.'));
		const events: ChatAgentEvent[] = [];
		const agent = makeAgent();
		expect(await agent.send('q', (e) => events.push(e))).toBe('Answer.');
		const kept = JSON.stringify(agent.messages);
		expect(kept).toContain('Connection refused');
		expect(kept).toContain('answered without searching the vault');
		expect(kept).not.toContain('1999');
		expect(researchEvents(events).filter((e) => e.phase === 'end').map((e) => e.ok)).toEqual([false, false]);
	});

	it('stop when the user stops the answer', async () => {
		const controller = new AbortController();
		let requests = 0;
		script(chatAsking(['a?', 'b?', 'c?', 'd?']), () => {
			requests++;
			controller.abort();
			return call('search_notes', { query: 'roof' });
		});
		await expect(makeAgent().send('q', () => undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
		const atStop = requests;
		await new Promise((r) => setTimeout(r, 50));
		expect(requests).toBe(atStop);
		expect(requests).toBeLessThanOrEqual(RESEARCH_CONCURRENCY);
	});

	it('stay inside a small context, and keep their reports short', async () => {
		let widest = 0;
		script(chatAsking(['heater?']), (ctx) => {
			widest = Math.max(widest, JSON.stringify(ctx.messages.slice(1)).length);
			return results(ctx).length < 5 ? call('read_note', { path: ['Home/Water Heater.md', 'Home/Roof.md', 'Home/Dishwasher.md'][results(ctx).length % 3] }) : say('x'.repeat(20000));
		});
		const agent = makeAgent(4096);
		await agent.send('q', () => undefined);
		expect(widest).toBeLessThan(4096 * 3);
		expect(JSON.stringify(agent.messages).length).toBeLessThan(5000);
	});

	it('are not offered when the chat runs without tools', async () => {
		let system = '';
		script((ctx) => {
			system = systemOf(ctx);
			return say('ok');
		}, () => say('no'));
		await makeAgent().send('q', () => undefined, undefined, { useTools: false });
		expect(system).not.toContain('research_vault');
		await makeAgent().send('q', () => undefined);
		expect(system).toContain('research_vault');
	});
});

describe('research helpers', () => {
	it('reads the questions small models send in other shapes', () => {
		expect(researchQuestions({ questions: 'one  thing?' })).toEqual(['one thing?']);
		expect(researchQuestions({ questions: '["a?", "b?"]' })).toEqual(['a?', 'b?']);
		expect(researchQuestions({ questions: ['a?', 'a?', ' ', 3, 'b?', 'c?', 'd?', 'e?'] })).toEqual(['a?', 'b?', 'c?', 'd?']);
		expect(researchQuestions({})).toEqual([]);
		expect(researchQuestions(undefined)).toEqual([]);
	});

	it('cuts long results at a line and says where to read on', () => {
		const note = `# A.md (lines 11-14 of 14, modified 2026-01-01)\n${['one', 'two', 'three', 'four'].join('\n')}`;
		expect(clipResult('read_note', note, 1000)).toBe(note);
		const cut = clipResult('read_note', note, note.length - 7);
		expect(cut).toContain('\ntwo\n[Cut');
		expect(cut).not.toContain('thre');
		expect(cut).toContain('start_line 13');
		// One line longer than the limit is shown in part instead of not at all.
		expect(clipResult('read_note', `# A.md (lines 1-2 of 2)\n${'x'.repeat(500)}\nend`, 100)).toMatch(/xxx…\n\[This line was cut.*start_line 2 /);
		// A long paragraph after a short line is shown in part too, and can be read again from its start.
		expect(clipResult('read_note', `# A.md (lines 1-3 of 3)\nshort\n${'x'.repeat(500)}\nend`, 100)).toMatch(/xxx…\n\[Cut.*start_line 2 /);
		expect(clipResult('grep_notes', 'a\nb\nc', 3)).toContain('Narrow the search');
	});

	it('describes the agents in the thinking panel', () => {
		expect(describeToolCall('research_vault', { questions: ['a?', 'b?'] })).toBe('Sending out 2 research agents');
		expect(describeResearch({ type: 'research', phase: 'start', agent: 1, question: 'a?' })).toContain('Agent 1: a?');
		expect(describeResearch({ type: 'research', phase: 'step', agent: 2, tool: 'search_notes', args: { query: 'roof' } })).toBe('Agent 2 · Searching notes for "roof"');
		expect(describeResearch({ type: 'research', phase: 'end', agent: 1, ok: true, notesRead: 1, sources: [] })).toContain('read 1 note');
		expect(describeResearch({ type: 'research', phase: 'end', agent: 1, ok: false, notesRead: 0, sources: [] })).toContain('without a report');
		expect(summarizeToolResult('research_vault', '## Report 1: a?\nx\n\n## Report 2: b?\ny', false)).toBe("2 reports added to the chat's context");
	});
});
