import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, toolResults, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");

/** Scripted words; the "what did I ask" answer is built from the history the plugin really sent. */
function reply(body: any) {
    const q = question(body);
    const results = toolResults(body);
    if (/what did I ask/i.test(q)) {
        const all = JSON.stringify(body.messages ?? []);
        return { text: all.includes("water heater") ? "Earlier in this chat you asked **when you replaced the water heater** (2024-03-15)." : "I don't see an earlier question in this chat." };
    }
    if (/water heater/i.test(q)) {
        if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "water heater replaced" } }] };
        if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: "Home/Water Heater Replacement.md" } }] };
        return { text: "You replaced the water heater on **2024-03-15** ([[Water Heater Replacement]])." };
    }
    if (/sourdough/i.test(q)) {
        if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "sourdough hydration" } }] };
        return { text: "Your sourdough recipe uses **75% hydration**." };
    }
    return { text: "OK." };
}

describe("Pi 1.12 upgrade demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", saveChatHistory: true });
        await browser.executeObsidian(async ({ app }) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            await plugin.chatHistory?.clear?.();
        });
        await k.openChat();
        await k.startRecording(OUT, "pi112-upgrade");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("The chat agent is upgraded to Pi 1.12 (from 1.10). Everything works as before", 3000);
        await k.caption("A question that searches and reads notes through the vault tools");
        await k.ask("When did I replace the water heater?");
        await k.pointAt(browser.$(`${k.CHAT} .local-llm-message-assistant:last-of-type .local-llm-assistant-response`));
        await browser.pause(1800);
        if (!/2024-03-15/.test(await k.lastAnswer())) throw new Error("tool answer missing");

        await k.caption("A follow-up: the agent remembers the conversation");
        await k.ask("What did I ask earlier?");
        if (!/water heater/.test(await k.lastAnswer())) throw new Error("follow-up lost the history");
        await browser.pause(1200);

        await k.caption("New chat, then reopen the first chat from History");
        await k.click(browser.$(`${k.CHAT} .local-llm-new-chat-button`), 800);
        await k.ask("What hydration is my sourdough?");
        await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 2000);
        const open = (await browser.$$(`${k.CHAT} .local-llm-history-open`).filter(async (b) => (await b.getText()).includes("water heater")))[0];
        await k.click(open, 1800);

        await k.caption("The reopened chat continues, with today's prompt and tools sent once");
        await k.ask("What did I ask earlier?");
        if (!/water heater/.test(await k.lastAnswer())) throw new Error("reopened chat lost its history");
        // Chat titles (PR #112) are asked for after an answer; check the last chat request.
        const chats = llm.requests.filter((r: any) => !/You name saved chats/.test(JSON.stringify(r.messages ?? [])));
        const last = chats[chats.length - 1];
        const systems = (last.messages ?? []).filter((m: any) => m.role === "system").length;
        if (systems !== 1) throw new Error(`expected one system message, got ${systems}`);
        if (!Array.isArray(last.tools) || last.tools.length === 0) throw new Error("tools were not sent");
        if ("max_tokens" in last || "temperature" in last) throw new Error("model parameters were sent");
        await browser.pause(1500);
        await k.caption("Done: tools, follow-ups, history and reopening all work on Pi 1.12", 2600);
    });
});
