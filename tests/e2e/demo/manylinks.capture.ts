import { browser } from "@wdio/globals";
import * as fs from "node:fs";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const OUT = path.join(ROOT, "demo-out");
const HEATER = "Home/Water Heater Replacement.md";
const FIRST = "List all my home, car, travel, recipe and finance notes on one line";
const SECOND = "When did I replace the water heater?";

// More than 26 note links with only spaces between them, then words. The patterns that take
// citation links out of an answer used to need seconds to minutes for a line like this.
const NAMES = ["Home", "Cars", "Travel", "Recipes", "Finance"].flatMap((folder) =>
    fs.readdirSync(path.join(ROOT, "tests", "e2e", "vault", folder))
        .filter((f) => f.endsWith(".md"))
        .map((f) => f.replace(/\.md$/, "")));
const LIST = `${NAMES.map((n) => `[[${n}]]`).join(" ")} are the notes I found.`;

function reply(body: any) {
    if (question(body).includes(SECOND)) {
        if (toolResults(body).length === 0) return { toolCalls: [{ name: "read_note", args: { path: HEATER } }] };
        return { text: "You replaced it on **March 15, 2024**. [[Water Heater Replacement]]" };
    }
    return { text: LIST };
}

const answers = () => browser.$$(`${k.CHAT} .local-llm-assistant-response`);
const sourceChips = () => browser.$$(`${k.CHAT} .local-llm-sources a.local-llm-source`);

describe("many links in one line", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 40 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model" });
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        if (NAMES.length < 27) throw new Error(`only ${NAMES.length} notes to link`);
        await k.startRecording(OUT, "manylinks");
        await k.openChat();
        await k.caption(`Ask for a long list: the answer is ${NAMES.length} note links on one line`, 0);
        await k.ask(FIRST);
        await browser.waitUntil(async () => (await answers()[0].$$("a.internal-link").length) === NAMES.length, {
            timeout: 20000, timeoutMsg: "links missing",
        });
        await k.caption("The answer finishes right away. Before, a line like this froze Obsidian", 3000);

        await k.caption("The chat keeps responding, so ask the next question", 0);
        await k.ask(SECOND);
        await browser.waitUntil(async () => (await answers().length) === 2 && (await answers()[1].getText()).includes("March 15"), {
            timeout: 20000, timeoutMsg: "no second answer",
        });
        await browser.pause(1000);
        const shown = await answers()[1].getText();
        if (shown.includes("Water Heater Replacement")) throw new Error(`citation still shown: ${shown}`);
        await k.caption("A link that only cites a source still moves to the Sources row", 0);
        const chip = sourceChips()[(await sourceChips().length) - 1];
        await k.pointAt(chip);
        await browser.pause(2500);

        await k.caption("Sources still open their notes", 0);
        await k.click(chip, 2500);
        const open = await browser.executeObsidian(({ app }) => app.workspace.getActiveFile()?.path ?? "");
        if (open !== HEATER) throw new Error(`opened ${open}`);
        await k.stopRecording();
    });
});
