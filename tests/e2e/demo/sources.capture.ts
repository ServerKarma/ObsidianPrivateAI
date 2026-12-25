import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const HEATER = "Home/Water Heater Replacement.md";
const DISHWASHER = "Home/Dishwasher Repair.md";
const INSURANCE = "Home/Home Insurance Policy.md";
const UPKEEP = [
    "Home/Furnace Filter Schedule.md", "Home/Roof Inspection.md", "Home/Sprinkler Winterization.md",
    "Home/Garage Door Opener.md", "Home/Garden Planting Calendar.md", "Home/Paint Colors.md", "Home/Wifi Network Setup.md",
];
const FIRST = "When did I replace the water heater?";
const SECOND = "What home upkeep is coming up?";

function reply(body: any) {
    const results = toolResults(body);
    if (question(body).includes(SECOND)) {
        if (results.length === 0) return { toolCalls: UPKEEP.map((p) => ({ name: "read_note", args: { path: p } })) };
        return { text: "Coming up: change the furnace filter, winterize the sprinklers before the first frost, and book the roof inspection." };
    }
    if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "water heater" } }] };
    if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: HEATER } }, { name: "read_note", args: { path: DISHWASHER } }] };
    return {
        text: `You replaced the water heater on **March 15, 2024**, and the plumber also fixed the dishwasher drain. ` +
            `Your [[Home Insurance Policy]] covers water damage from it.`,
    };
}

const openNote = () => browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path ?? "");
const sourceChips = () => browser.$$(`${k.CHAT} .local-llm-sources a.local-llm-source`);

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

describe("sources", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", saveChatHistory: true });
        await closeNotes();
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        await k.startRecording(OUT, "sources");
        await k.openChat();
        await k.caption("Ask a question about your notes", 0);
        await k.ask(FIRST);
        await browser.waitUntil(async () => (await sourceChips().length) === 3, { timeout: 20000, timeoutMsg: "no sources" });
        await k.caption("Sources under the answer: the 2 notes it read, plus the note it links to", 0);
        await k.pointAt(sourceChips()[0]);
        await browser.pause(2500);

        await k.caption("Click a source to open that note", 0);
        await k.click(sourceChips()[0], 2500);
        await expectOpen(HEATER);
        await k.click(sourceChips()[2], 2500);
        await expectOpen(INSURANCE);

        await closeNotes();
        await k.caption("The link in the answer text still opens its note", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-assistant-response a.internal-link`), 2500);
        await expectOpen(INSURANCE);

        await closeNotes();
        await k.caption("The thought process still shows each tool call", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-thinking-toggle`), 2500);

        await k.caption("An answer that read many notes shows 5, then \"+2 more\"", 0);
        await k.ask(SECOND);
        await browser.waitUntil(async () => (await sourceChips().length) === 10, { timeout: 20000, timeoutMsg: "no second sources" });
        await browser.pause(1500);
        const more = browser.$(`${k.CHAT} .local-llm-sources-more`);
        await k.click(more, 2500);
        await k.click((await sourceChips())[9], 2500);
        await expectOpen(UPKEEP[6]);

        await closeNotes();
        await k.caption("Reopen the chat from History: its sources come back", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-new-chat-button`), 1500);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 2200);
        const row = browser.$$(`${k.CHAT} .local-llm-history-item .local-llm-history-open`)[0];
        await k.click(row, 2500);
        await browser.waitUntil(async () => (await sourceChips().length) >= 3, { timeout: 10000, timeoutMsg: "sources not restored" });
        await k.click(sourceChips()[1], 2500);
        await expectOpen(DISHWASHER);
        await k.stopRecording();
    });
});
