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
        const hist = browser.$(`${k.CHAT} .local-llm-history-button`);
        for (const [el, icon] of [[hist, "lucide-history"], [btn, "lucide-square-pen"]] as const) {
            if (!(await el.$(`svg.${icon}`).isExisting())) throw new Error("missing icon " + icon);
            if ((await el.getText()).trim() !== "") throw new Error("button still has text");
        }
        await k.caption("History and New chat are now icons, like the menu button", 0);
        await k.pointAt(hist);
        await browser.pause(1500);
        await k.pointAt(btn);
        await browser.pause(1500);

        await k.caption("Chatting works as before", 0);
        await k.ask("When did I replace the water heater?");
        if (!/March 15, 2024/.test(await k.lastAnswer())) throw new Error("answer missing");
        await browser.pause(1500);

        await k.caption("The new chat icon clears the conversation", 0);
        await k.click(btn, 2000);

        await k.caption("The history icon still lists the earlier chat", 0);
        await k.click(hist, 2500);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-back`), 1500);
        await k.stopRecording();
    });
});
