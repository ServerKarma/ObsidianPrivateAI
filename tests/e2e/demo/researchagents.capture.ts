import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer, type Reply } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const BROAD = "Give me an overview of the big repairs and maintenance on my house and car.";
const SIMPLE = "When did I replace the water heater?";
const HEATER = "Home/Water Heater Replacement.md";

const isResearcher = (body: any) => JSON.stringify(body.messages?.[0]?.content ?? "").includes("You are a research agent");

/** What each research agent looks into: its question, its search and the notes it reads. */
const TOPICS = [
    { ask: "What was replaced or repaired in the house, and when?", query: "replaced repair", notes: [HEATER, "Home/Dishwasher Repair.md", "Home/Garage Door Opener.md"] },
    { ask: "What regular home upkeep is due?", query: "inspection filter winterize", notes: ["Home/Roof Inspection.md", "Home/Furnace Filter Schedule.md", "Home/Sprinkler Winterization.md"] },
    { ask: "What work was done on the cars?", query: "brakes tires maintenance", notes: ["Cars/Brake Job Notes.md", "Cars/Honda Civic Maintenance Log.md", "Cars/Subaru Outback Tires.md"] },
];

function researcher(body: any): Reply {
    const topic = TOPICS.find((t) => JSON.stringify(body.messages).includes(t.ask))!;
    const results = toolResults(body);
    if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: topic.query } }] };
    if (results.length <= topic.notes.length) return { toolCalls: [{ name: "read_note", args: { path: topic.notes[results.length - 1] } }] };
    // Real evidence: the first line under each note's heading, as the agent read it.
    const facts = results.slice(1).map((r) => r.split("\n").slice(1).find((l) => l.trim() && !l.startsWith("#")) ?? "");
    return { text: topic.notes.map((n, i) => `- ${n}: "${facts[i].trim()}"`).join("\n") };
}

function reply(body: any): Reply {
    if (isResearcher(body)) return researcher(body);
    const results = toolResults(body);
    if (question(body).includes(SIMPLE)) {
        if (results.length === 0) return { toolCalls: [{ name: "read_note", args: { path: HEATER } }] };
        return { text: "You replaced it on **March 15, 2024**." };
    }
    if (results.length === 0) return { thinking: "This spans many notes, so I'll send out research agents.", toolCalls: [{ name: "research_vault", args: { questions: TOPICS.map((t) => t.ask) } }] };
    const quotes = results[0].match(/^- .*?: ".*"$/gm) ?? [];
    return { text: `Here is what your notes say:\n\n${quotes.map((q) => q.replace(/^- (?:.*\/)?(.*?)\.md: "(.*)"$/, "- **$1**: $2")).join("\n")}` };
}

const sentBy = (llm: FakeServer, who: (body: any) => boolean) =>
    Math.max(...llm.requests.filter(who).map((b) => JSON.stringify(b.messages.slice(1)).length));

/**
 * Research agents: a broad question goes out to three helpers, and only their reports come back.
 *   DEMO=researchagents xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("Research agents demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 45 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model" });
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.openChat();
        await k.startRecording(OUT, "research-agents");
        await k.caption("Ask something that spans many notes", 600);
        await k.ask(BROAD);
        const notes = await browser.execute((chat) => document.querySelectorAll(`${chat} .local-llm-sources a.local-llm-source`).length, k.CHAT);
        if (notes !== 9) throw new Error(`${notes} sources, expected 9`);
        await k.caption("The answer comes from 3 research agents. Their notes are listed as sources", 2600);

        await k.caption("The thought process shows each agent's question, searches and reads", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-thinking-toggle`), 1200);
        await k.readThinking(7000);
        const chatRequests = JSON.stringify(llm.requests.filter((b) => !isResearcher(b)).map((b) => b.messages));
        if (chatRequests.includes("Rheem")) throw new Error("note text reached the chat's context");
        await k.caption("Only the 3 short reports entered the chat's context, not the 9 notes", 3000);
        await k.click(browser.$(`${k.CHAT} .local-llm-thinking-toggle`), 800);

        await k.caption("Sources still open their notes", 0);
        await k.click(browser.$$(`${k.CHAT} .local-llm-sources a.local-llm-source`)[0], 2200);

        await k.caption("A simple question still goes straight to the note, with no agents", 0);
        await k.ask(SIMPLE);
        if (!/March 15, 2024/.test(await k.lastAnswer())) throw new Error("simple answer missing");
        await browser.pause(1500);

        await k.caption("Stop ends the research agents too", 0);
        await k.ask(BROAD, false);
        await browser.waitUntil(async () => llm.requests.filter(isResearcher).length > 14, { timeout: 20000 });
        await k.click(browser.$(`${k.CHAT} .local-llm-stop-button`), 300);
        await k.turnOver();
        const atStop = llm.requests.length;
        await browser.pause(1500);
        if (llm.requests.length !== atStop) throw new Error("agents kept working after Stop");
        console.log(`largest agent request ${sentBy(llm, isResearcher)} chars, chat ${sentBy(llm, (b) => !isResearcher(b))}`);
    });
});
