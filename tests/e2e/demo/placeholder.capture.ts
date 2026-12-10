import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const NOTE = "Home/Water Heater Replacement.md";

function reply(body: any) {
    const results = toolResults(body);
    if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "water heater replaced" } }] };
    if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: NOTE } }] };
    return { text: "You replaced the water heater on **March 15, 2024** (from *Water Heater Replacement*)." };
}

describe("placeholder", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model" });
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        await k.startRecording(OUT, "placeholder");
        const placeholder = () => browser.$("textarea.local-llm-input").getAttribute("placeholder");
        await k.caption("A new chat's message box says \"Where should we start?\"");
        await k.openChat();
        if (await placeholder() !== "Where should we start?") throw new Error("placeholder: " + await placeholder());
        await browser.pause(3000);

        await k.caption("Ask the first question", 0);
        await k.ask("When did I replace the water heater?");
        const answer = await k.lastAnswer();
        if (!/March 15, 2024/.test(answer)) throw new Error("answer: " + answer);
        await k.caption("After the first message it says \"Ask Private Local AI\"", 0);
        if (await placeholder() !== "Ask Private Local AI") throw new Error("placeholder: " + await placeholder());
        await k.click(browser.$("textarea.local-llm-input"), 3500);

        await k.caption("A new chat shows \"Where should we start?\" again", 0);
        await k.click(browser.$(".local-llm-new-chat-button"), 1500);
        if (await placeholder() !== "Where should we start?") throw new Error("placeholder: " + await placeholder());
        await browser.pause(2500);

        await k.caption("Reopening a saved chat keeps \"Ask Private Local AI\"", 0);
        await k.click(browser.$(".local-llm-history-button"), 1500);
        await k.click(browser.$(".local-llm-history-open"), 1500);
        if (await placeholder() !== "Ask Private Local AI") throw new Error("placeholder: " + await placeholder());
        await browser.pause(2500);
        await k.stopRecording();
    });
});
