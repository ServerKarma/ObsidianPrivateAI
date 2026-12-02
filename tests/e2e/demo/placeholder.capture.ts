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
        await k.caption("The empty chat box now says \"Where should we start?\"");
        await k.openChat();
        const ph = await browser.$("textarea.local-llm-input").getAttribute("placeholder");
        if (ph !== "Where should we start?") throw new Error("placeholder: " + ph);
        await browser.pause(3000);

        await k.caption("Chatting works as before", 0);
        await k.ask("When did I replace the water heater?");
        const answer = await k.lastAnswer();
        if (!/March 15, 2024/.test(answer)) throw new Error("answer: " + answer);
        await browser.pause(2000);

        await k.caption("A new chat shows the new prompt again", 0);
        await k.click(browser.$(".local-llm-new-chat-button"), 3000);
        await k.stopRecording();
    });
});
