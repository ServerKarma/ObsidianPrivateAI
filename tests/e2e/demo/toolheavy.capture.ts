import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const BIG = "Projects/Work export.md";

/** A note of about 1.5 MB, like an exported work log, that every search keeps hitting. */
const BIG_NOTE = Array.from({ length: 20000 }, (_, i) =>
    `${i + 1}. Weekly sync notes about the project budget, the family trust paperwork and the estate plan.`).join("\n")
    + "\nGeneric trust name: Shiba Sanctuary Trust";

const THINKING = Array.from({ length: 25 }, (_, i) =>
    `Step ${i + 1}: look for more threads in the vault that could become a trust name, then compare them.`).join("\n");

function toolsSoFar(body: any): number {
    return (body.messages ?? []).filter((m: any) => m.role === "tool").length;
}

function reply(body: any) {
    if (/agenda/i.test(question(body))) return { text: "Your agenda has three items: **trusts**, **sabbatical projects** and **next steps**." };
    const round = toolsSoFar(body) / 5;
    if (round < 8) {
        return {
            thinking: THINKING, thinkingChunk: 6, thinkingDelayMs: 3,
            toolCalls: [
                { name: "search_notes", args: { query: `trust name idea ${round}` } },
                { name: "search_notes", args: { query: "family trust estate" } },
                { name: "grep_notes", args: { pattern: "trust" } },
                { name: "grep_notes", args: { pattern: "sanctuary" } },
                { name: "read_note", args: { path: BIG, start_line: 1 + round * 200 } },
            ],
        };
    }
    return { thinking: THINKING, text: "Ten names, with where each came from:\n\n" + Array.from({ length: 10 }, (_, i) =>
        `${i + 1}. **${["Shiba Sanctuary", "Cedar Line", "Hearthstone", "Low and Slow", "Builder's Table"][i % 5]} ${i < 5 ? "Trust" : "Family Trust"}**`).join("\n") };
}

/** The longest time the window could not respond since the last call, from a 20 ms heartbeat. */
const longestStall = () => browser.execute(() => {
    const w = window as any;
    const worst = w.__demoStall?.worst ?? 0;
    if (w.__demoStall) w.__demoStall.worst = 0;
    return Math.round(worst);
});

/**
 * A long research turn: 40 tool calls over a vault with a 1.5 MB note, with lots of thinking.
 *   DEMO=toolheavy xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("Tool-heavy turn stays responsive demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 10 });
        await k.setupWindow();
        await browser.executeObsidian(async ({ app }, p, body) => {
            if (!app.vault.getFileByPath(p)) {
                if (!app.vault.getFolderByPath("Projects")) await app.vault.createFolder("Projects");
                await app.vault.create(p, body);
            }
        }, BIG, BIG_NOTE);
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model" });
        await k.openChat();
        await browser.execute(() => {
            const w = window as any;
            w.__demoStall = { worst: 0 };
            let last = performance.now();
            window.setInterval(() => {
                const now = performance.now();
                w.__demoStall.worst = Math.max(w.__demoStall.worst, now - last - 20);
                last = now;
            }, 20);
        });
        await k.startRecording(OUT, "tool-heavy-responsive");
    });

    after(async function () {
        await k.stopRecording();
        await browser.executeObsidian(async ({ app }, p) => {
            const f = app.vault.getFileByPath(p);
            if (f) await app.vault.delete(f);
        }, BIG);
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("Fix: long research questions with dozens of tool calls no longer freeze Obsidian", 2600);
        await k.caption("The vault has a 1.5 MB note that every search hits. Ask for deep research", 600);
        await longestStall();
        await k.ask("I want you to take 10 minutes and deeply research 10 possible names of my trust.", false);
        await browser.pause(2500);

        await k.caption("While it searches, the chat stays usable: hide and show its thinking", 600);
        const toggle = async () => {
            const toggles = await browser.$$(`${k.CHAT} .local-llm-thinking-toggle`);
            await k.click(toggles[toggles.length - 1], 800);
        };
        await toggle();
        await toggle();
        await k.turnOver(120000);
        const calls = llm.requests.reduce((n, b) => Math.max(n, toolsSoFar(b)), 0);
        const worst = await longestStall();
        if (calls < 40) throw new Error(`only ${calls} tool calls`);
        if (worst > 400) throw new Error(`window blocked for ${worst} ms`);
        await k.caption(`${calls} tool calls, and the window never stopped for more than ${worst} ms`, 3400);

        await k.caption("The steps are all in the thought process", 600);
        await toggle();
        await k.readThinking(3500);
        await toggle();

        await k.caption("Stop still ends a long answer at once", 600);
        await k.ask("Research ten more names.", false);
        await browser.pause(2000);
        const stop = await browser.$(`${k.CHAT} .local-llm-stop-button`);
        await k.pointAt(stop);
        const pressed = Date.now();
        await stop.click();
        await browser.waitUntil(async () => browser.execute((chat) => !document.querySelector(`${chat} .local-llm-stop-button-visible`), k.CHAT), { timeout: 3000 });
        await k.caption(`Stopped in ${Date.now() - pressed} ms`, 2200);

        await k.caption("And the next question works right away", 600);
        await k.ask("What's on my agenda?");
        if (!/three items/.test(await k.lastAnswer())) throw new Error("follow-up answer missing");
        await k.caption("Done: long research turns keep Obsidian responsive", 2600);
    });
});
