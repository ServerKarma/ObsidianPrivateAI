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

describe("rename", function () {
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
        await k.startRecording(OUT, "rename");
        await k.caption("The plugin is now called Private Local AI");

        await k.openPluginSettings();
        await k.caption("Community plugins shows the new name and description", 0);
        await k.click(browser.$("(//div[contains(@class,'vertical-tab-nav-item')][normalize-space()='Community plugins'])[1]"), 2500);
        await k.caption("Its settings tab has the new name too", 0);
        await k.click(browser.$("(//div[contains(@class,'vertical-tab-nav-item')][normalize-space()='Private Local AI'])[1]"), 2500);
        await k.closeSettings();

        await k.caption("The chat works as before", 0);
        await k.openChat();
        await browser.pause(1500);
        await k.ask("When did I replace the water heater?");
        const answer = await k.lastAnswer();
        if (!/March 15, 2024/.test(answer)) throw new Error("answer: " + answer);
        await browser.pause(2500);
        await k.stopRecording();
    });
});
