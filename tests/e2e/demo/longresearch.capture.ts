import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, question, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const TRIPS = 40;
const place = (i: number) => ["Lisbon", "Kyoto", "Banff", "Oaxaca", "Reykjavik", "Hanoi", "Tasmania", "Porto"][i % 8];
const tripPath = (i: number) => `Trips/${String(i + 1).padStart(2, "0")} ${place(i)}.md`;
const tripNote = (i: number) => `# ${place(i)} trip ${i + 1}\n\nRating: ${(i * 7) % 10 + 1}/10\n\n`
    + Array.from({ length: 40 }, (_, j) => `- Day ${j + 1}: walked the old town, ate well, wrote notes about the trip.`).join("\n");

const toolsSoFar = (body: any) => (body.messages ?? []).filter((m: any) => m.role === "tool").length;
/** Characters of conversation the plugin sent in one request. */
const requestChars = (body: any) => JSON.stringify(body.messages ?? []).length;

function reply(body: any) {
    if (/weather/i.test(question(body))) return { text: "Your Banff notes say to pack layers: it snowed in June." };
    const n = toolsSoFar(body);
    if (/forever/i.test(question(body))) return { thinking: "Keep looking.", toolCalls: [{ name: "grep_notes", args: { pattern: `Day ${toolResults(body).length + 1}:` } }] };
    if (n < TRIPS) {
        return {
            thinking: n === 0 ? "I'll read every trip note, one at a time, and keep a short note of each." : `Trip ${n} read. Next: ${tripPath(n)}.`,
            toolCalls: [{ name: "read_note", args: { path: tripPath(n) } }],
        };
    }
    return { text: `I read all ${TRIPS} trip notes. The ones you'd repeat:\n\n1. **Kyoto**: rated highest every time\n2. **Banff**: you planned to go back in winter\n3. **Porto**: \"best food of the year\"\n\nSkip next time: **Reykjavik** in March (rain every day).` };
}

/**
 * The agent keeps working on a long research task: 40 tool rounds in one answer, with older results
 * shortened so every request still fits the model's context.
 *   DEMO=longresearch xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("Long research tasks demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 8 });
        await k.setupWindow();
        await browser.executeObsidian(async ({ app }, notes) => {
            if (!app.vault.getFolderByPath("Trips")) await app.vault.createFolder("Trips");
            for (const [p, body] of notes) if (!app.vault.getFileByPath(p)) await app.vault.create(p, body);
        }, Array.from({ length: TRIPS }, (_, i) => [tripPath(i), tripNote(i)]));
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", maxToolRounds: 50 });
        await k.openChat();
        await k.startRecording(OUT, "long-research");
    });

    after(async function () {
        await k.stopRecording();
        await browser.executeObsidian(async ({ app }) => {
            const folder = app.vault.getFolderByPath("Trips");
            if (folder) await app.vault.delete(folder, true);
        });
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("New: the agent can work through long research tasks", 2600);
        await k.caption("Settings: Max tool rounds now goes up to 200, or No limit (default 50, was 8)", 600);
        await k.openPluginSettings();
        const select = await k.settingControl("Max tool rounds");
        await select.scrollIntoView({ block: "center" });
        await browser.pause(800);
        await k.pick("Max tool rounds", "No limit");
        await k.caption("Pick No limit: the agent keeps going until it has covered the question", 1800);
        await k.closeSettings();

        await k.caption(`Ask a question that means reading all ${TRIPS} trip notes`, 600);
        await k.ask(`Go through all ${TRIPS} of my trip notes and tell me which trips I'd repeat and why.`, false);
        await k.turnOver(240000);
        const calls = llm.requests.reduce((n, b) => Math.max(n, toolsSoFar(b)), 0);
        if (calls < TRIPS) throw new Error(`only ${calls} tool calls`);
        const widest = Math.max(...llm.requests.map(requestChars));
        const shortened = llm.requests.some((b) => JSON.stringify(b.messages).includes("shortened to fit"));
        if (!shortened) throw new Error("no tool result was shortened");
        if (!/Kyoto/.test(await k.lastAnswer())) throw new Error("final answer missing");
        await k.caption(`${calls} rounds of reading in one answer (the old limit stopped it at 8)`, 3000);
        // About 3 characters a token, plus the request's JSON: an 8k-token model's window.
        if (widest > 40000) throw new Error(`a request grew to ${widest} characters`);
        await k.caption("Older tool results were shortened, so every request still fit the model's 8k context", 3400);

        await k.caption("Stop still ends a long task at once", 600);
        await k.ask("Keep reading my trips forever.", false);
        await browser.pause(2500);
        const stop = await browser.$(`${k.CHAT} .local-llm-stop-button`);
        await k.pointAt(stop);
        await stop.click();
        await browser.waitUntil(async () => browser.execute((chat) => !document.querySelector(`${chat} .local-llm-stop-button-visible`), k.CHAT), { timeout: 3000 });
        await browser.pause(1200);

        await k.caption("And the next question works right away", 600);
        await k.ask("What did I say about the weather in Banff?");
        if (!/layers/.test(await k.lastAnswer())) throw new Error("follow-up answer missing");
        await k.caption("Done: long research tasks, with Stop always in reach", 2600);
    });
});
