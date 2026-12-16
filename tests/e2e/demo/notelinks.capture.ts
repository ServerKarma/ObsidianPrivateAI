import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const NOTE = "Home/Water Heater Replacement.md";
const OTHER = "Home/Dishwasher Repair.md";

function reply(body: any) {
    const results = toolResults(body);
    if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "water heater" } }] };
    if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: NOTE } }] };
    if (results.length === 2) return { toolCalls: [{ name: "read_note", args: { path: OTHER } }] };
    return {
        text: `I found it. The note is [[${NOTE}]].\n\nYou replaced the water heater on **March 15, 2024**. ` +
            `The [dishwasher note](Home/Dishwasher%20Repair.md) mentions the same plumber.`,
    };
}

const openNote = () => browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path ?? "");
const answerLinks = () => browser.$$(`${k.CHAT} .local-llm-assistant-response a.internal-link`);

async function expectOpen(pathWanted: string): Promise<void> {
    await browser.waitUntil(async () => (await openNote()) === pathWanted, {
        timeout: 5000, timeoutMsg: `${pathWanted} did not open (active: ${await openNote()})`,
    });
}

async function closeNotes(): Promise<void> {
    await browser.executeObsidian(({ app }) => {
        for (const leaf of app.workspace.getLeavesOfType("markdown")) leaf.detach();
    });
    await browser.pause(800);
}

describe("notelinks", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", contextNotesVisible: true });
        await closeNotes();
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        await k.startRecording(OUT, "notelinks");
        await k.openChat();
        await k.caption("Ask about a note", 0);
        await k.ask("When did I replace the water heater?");
        await browser.waitUntil(async () => (await answerLinks().length) === 2, { timeout: 20000 });
        await browser.pause(1500);

        await k.caption("Click the note link in the answer text: it opens the note", 0);
        await k.click(answerLinks()[0], 2500);
        await expectOpen(NOTE);

        await k.caption("A Markdown link in the answer opens its note too", 0);
        await k.click(answerLinks()[1], 2500);
        await expectOpen(OTHER);

        await closeNotes();
        await k.caption("The \"Read 2 notes\" list below still opens notes", 0);
        await k.click(browser.$$(`${k.CHAT} .local-llm-used-note-item`)[0], 2500);
        await expectOpen(NOTE);
        await k.stopRecording();
    });
});
