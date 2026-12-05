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

describe("newchat", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", saveChatHistory: true });
        await browser.executeObsidian(async ({ app }) => {
            await (app as any).plugins.plugins["private-ai"].chatHistory?.clear?.();
        });
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        await k.openChat();
        await k.startRecording(OUT, "newchat");
        const btn = browser.$(`${k.CHAT} .local-llm-new-chat-button`);
        const label = await btn.getText();
        if (label !== "New chat") throw new Error("button: " + label);
        await k.caption("The header button now reads \"New chat\", in sentence case like History", 0);
        await k.pointAt(btn);
        await browser.pause(3000);

        await k.caption("Chatting works as before", 0);
        await k.ask("When did I replace the water heater?");
        if (!/March 15, 2024/.test(await k.lastAnswer())) throw new Error("answer missing");
        await browser.pause(1500);

        await k.caption("New chat clears the conversation", 0);
        await k.click(btn, 2000);

        await k.caption("History still lists the earlier chat", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 2500);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-back`), 1500);
        await k.stopRecording();
    });
});
