import { browser } from "@wdio/globals";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Finds what makes Obsidian's window stop responding during a long agent turn.
 *
 * Runs PROFILE_PROMPT once against the local server in PROFILE_PLUGIN_DATA (the plugin's own
 * data.json, so the same server, model and exclusions), on the vault in PROFILE_VAULT, and
 * records every stretch where the window's event loop was blocked, with what was running then:
 * a vault tool (name, time, size of its result), a draw of the streaming answer, or neither.
 * Only timings and sizes are written to PROFILE_OUT, never note text or tool arguments.
 */
const PROMPT = process.env.PROFILE_PROMPT ?? "Search my notes for anything about trusts and summarize it.";
const OUT = process.env.PROFILE_OUT ?? path.resolve("freeze-profile.json");
const CHAT = '[data-type="local-llm-chat-view"]';

describe("Freeze profile on a real vault", function () {
    it("runs the prompt and records where the window was blocked", async function () {
        const data = process.env.PROFILE_PLUGIN_DATA ? JSON.parse(fs.readFileSync(process.env.PROFILE_PLUGIN_DATA, "utf8")) : {};
        const imageCache = process.env.PROFILE_IMAGE_CACHE ? fs.readFileSync(process.env.PROFILE_IMAGE_CACHE, "utf8") : null;

        const warm = await browser.executeObsidian(async ({ app }, settings, cache) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            Object.assign(plugin.settings, settings);
            await plugin.saveSettings();
            if (cache) {
                await app.vault.adapter.write(`${plugin.manifest.dir}/image-text-cache.json`, cache);
                await plugin.agentRuntime.imageCache.load();
            }
            const started = performance.now();
            await plugin.agentRuntime.warmIndex();
            const notes = plugin.agentRuntime.search.indexedCount;

            const w = window as any;
            const prof = { t0: performance.now(), stalls: [] as any[], tools: [] as any[], draws: [] as any[], current: [] as string[] };
            w.__freezeProfile = prof;
            // A 20 ms heartbeat: any gap well past that is time the window could not respond.
            let last = performance.now();
            window.setInterval(() => {
                const now = performance.now();
                const gap = now - last;
                if (gap > 120) prof.stalls.push({ at: Math.round(last - prof.t0), ms: Math.round(gap), during: [...prof.current] });
                last = now;
            }, 20);
            for (const tool of plugin.agentRuntime.tools) {
                const run = tool.run.bind(tool);
                tool.run = async (args: unknown) => {
                    const label = `tool:${tool.name}`;
                    const s = performance.now();
                    prof.current.push(label);
                    let size = 0;
                    try {
                        const text = await run(args);
                        size = text.length;
                        return text;
                    } finally {
                        prof.current.splice(prof.current.indexOf(label), 1);
                        prof.tools.push({ name: tool.name, at: Math.round(s - prof.t0), ms: Math.round(performance.now() - s), resultChars: size });
                    }
                };
            }
            const view = app.workspace.getLeavesOfType("local-llm-chat-view")[0]?.view as any;
            return { warmMs: Math.round(performance.now() - started), notes, hasView: !!view };
        }, data, imageCache);
        console.log(`[profile] index warmed in ${warm.warmMs} ms over ${warm.notes} documents`);

        await browser.executeObsidianCommand("private-ai:open-local-llm-chat");
        await browser.$(`${CHAT} textarea.local-llm-input`).waitForExist({ timeout: 20000 });
        const patched = await browser.executeObsidian(async ({ app }) => {
            const leaves = app.workspace.getLeavesOfType("local-llm-chat-view");
            const view = leaves[leaves.length - 1].view as any;
            await view.welcomeReady;
            const prof = (window as any).__freezeProfile;
            const draw = view.drawStreamingMessage?.bind(view);
            if (draw) {
                view.drawStreamingMessage = async (id: string) => {
                    const s = performance.now();
                    prof.current.push("draw");
                    try {
                        await draw(id);
                    } finally {
                        prof.current.splice(prof.current.indexOf("draw"), 1);
                        const m = view.messages.find((x: any) => x.id === id);
                        const thinking = (m?.thinkingBlocks ?? []).join("").length;
                        prof.draws.push({ at: Math.round(s - prof.t0), ms: Math.round(performance.now() - s), answerChars: m?.content?.length ?? 0, thinkingChars: thinking });
                    }
                };
            }
            return { leaves: leaves.length, draw: !!draw };
        });
        console.log(`[profile] chat views: ${patched.leaves}, draw timing: ${patched.draw}`);

        const started = Date.now();
        await browser.$(`${CHAT} textarea.local-llm-input`).setValue(PROMPT);
        await browser.execute((chat) => (document.querySelector(`${chat} .local-llm-send-button`) as HTMLElement).click(), CHAT);
        await browser.waitUntil(async () => browser.execute((chat) => {
            const send = document.querySelector(`${chat} .local-llm-send-button`) as HTMLButtonElement | null;
            return !!send && !send.disabled && !document.querySelector(`${chat} .local-llm-stop-button-visible`);
        }, CHAT), { timeout: 35 * 60 * 1000, interval: 500 });
        const turnMs = Date.now() - started;

        const prof = await browser.execute(() => {
            const p = (window as any).__freezeProfile;
            return { stalls: p.stalls, tools: p.tools, draws: p.draws };
        });
        const answerChars = await browser.execute((chat) => {
            const all = document.querySelectorAll(`${chat} .local-llm-message-assistant .local-llm-message-content`);
            return (all[all.length - 1]?.textContent ?? "").length;
        }, CHAT);

        const sum = (xs: any[]) => xs.reduce((n, x) => n + x.ms, 0);
        // The heartbeat notices a stall only after it ends, so match stalls to work by time.
        const overlaps = (s: any, spans: any[]) => spans.some((w) => w.at < s.at + s.ms && s.at < w.at + w.ms);
        for (const s of prof.stalls) {
            s.during = [...new Set([...prof.tools.filter((t: any) => overlaps(s, [t])).map((t: any) => `tool:${t.name}`),
                ...(overlaps(s, prof.draws) ? ["draw"] : [])])];
        }
        const byTool = new Map<string, { calls: number; ms: number; maxMs: number; maxChars: number }>();
        for (const t of prof.tools) {
            const e = byTool.get(t.name) ?? { calls: 0, ms: 0, maxMs: 0, maxChars: 0 };
            e.calls++; e.ms += t.ms; e.maxMs = Math.max(e.maxMs, t.ms); e.maxChars = Math.max(e.maxChars, t.resultChars);
            byTool.set(t.name, e);
        }
        const summary = {
            turnMs, answerChars, indexWarmMs: warm.warmMs, indexedDocuments: warm.notes,
            blockedMsTotal: sum(prof.stalls), stallsOver1s: prof.stalls.filter((s: any) => s.ms > 1000).length,
            longestStalls: [...prof.stalls].sort((a: any, b: any) => b.ms - a.ms).slice(0, 15),
            blockedMsDuring: {
                tools: sum(prof.stalls.filter((s: any) => overlaps(s, prof.tools))),
                draws: sum(prof.stalls.filter((s: any) => overlaps(s, prof.draws))),
                other: sum(prof.stalls.filter((s: any) => !overlaps(s, prof.tools) && !overlaps(s, prof.draws))),
            },
            toolCalls: prof.tools.length, tools: Object.fromEntries(byTool),
            draws: { count: prof.draws.length, totalMs: sum(prof.draws), slowest: [...prof.draws].sort((a: any, b: any) => b.ms - a.ms).slice(0, 5) },
        };
        fs.writeFileSync(OUT, JSON.stringify({ summary, ...prof }, null, 2));
        console.log(`[profile] ${JSON.stringify(summary, null, 2)}`);
        console.log(`[profile] full timeline written to ${OUT}`);
    });
});
