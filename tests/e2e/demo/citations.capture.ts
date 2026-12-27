import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const HEATER = "Home/Water Heater Replacement.md";
const DISHWASHER = "Home/Dishwasher Repair.md";
const INSURANCE = "Home/Home Insurance Policy.md";
const FIRST = "When did I replace the water heater?";
const SECOND = "Which notes mention the plumber?";

// What a small local model often writes: an in-sentence link, a link tacked on after the last
// sentence, and a closing "Sources:" list. Only the in-sentence link should show.
const FIRST_ANSWER =
    "You replaced the water heater on **March 15, 2024**. Your [[Home Insurance Policy]] note says water damage from it is covered. [[Water Heater Replacement]]\n\n" +
    "**Sources:**\n- [[Water Heater Replacement]]\n- [[Dishwasher Repair]]";

function reply(body: any) {
    const results = toolResults(body);
    if (results.length === 0) return { toolCalls: [{ name: "read_note", args: { path: HEATER } }, { name: "read_note", args: { path: DISHWASHER } }] };
    if (question(body).includes(SECOND)) {
        return { text: "These notes mention the plumber:\n\n- [[Water Heater Replacement]]\n- [[Dishwasher Repair]]" };
    }
    return { text: FIRST_ANSWER };
}

const openNote = () => browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path ?? "");
const answers = () => browser.$$(`${k.CHAT} .local-llm-assistant-response`);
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

describe("citations", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model" });
        await closeNotes();
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        await k.startRecording(OUT, "citations");
        await k.openChat();
        await k.caption("Ask a question about your notes", 0);
        await k.ask(FIRST);
        await browser.waitUntil(async () => (await sourceChips().length) === 3, { timeout: 20000, timeoutMsg: "no sources" });
        const shown = await answers()[0].getText();
        if (shown.includes("Water Heater Replacement") || /Sources:/.test(shown)) throw new Error(`citations still shown: ${shown}`);
        await k.caption("The model ended with a note link and a \"Sources:\" list. Both are left out: the Sources row has them", 0);
        await k.pointAt(sourceChips()[0]);
        await browser.pause(3500);

        await k.caption("A link the answer talks about stays, and still opens its note", 0);
        await k.click(answers()[0].$("a.internal-link"), 2500);
        await expectOpen(INSURANCE);

        await closeNotes();
        await k.caption("Sources still open their notes", 0);
        await k.click(sourceChips()[0], 2500);
        await expectOpen(HEATER);

        await closeNotes();
        await k.caption("When you ask for a list of notes, the links are the answer, so they stay", 0);
        await k.ask(SECOND);
        await browser.waitUntil(async () => (await answers()[1].$$("a.internal-link").length) === 2, { timeout: 20000, timeoutMsg: "list links missing" });
        await browser.pause(1500);
        await k.click(answers()[1].$$("a.internal-link")[1], 2500);
        await expectOpen(DISHWASHER);
        await k.stopRecording();
    });
});
