import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const OLD_QUESTION = "Can you look through my notes and tell me which of my houseplants need repotting this spring?";
const HEATER = "When did we replace the water heater in the basement, and how much did the plumber charge us for it?";
const BREAD = "My sourdough starter smells like nail polish remover and isn't rising anymore. What am I doing wrong?";
const TITLE_SYSTEM = "You name saved chats";

function reply(body: any) {
    const system = String(body.messages?.[0]?.content ?? "");
    if (system.startsWith(TITLE_SYSTEM)) {
        const convo = String(body.messages?.[1]?.content ?? "");
        if (/water heater/i.test(convo)) return { text: "Water heater replacement and cost" };
        if (/sourdough/i.test(convo)) return { text: "\"Fixing a hungry sourdough starter.\"" };
        return { text: "Untitled chat" };
    }
    const q = question(body);
    if (/tankless/i.test(q)) return { text: "A tankless unit would have cost about **$2,300** installed, so the tank was cheaper up front." };
    if (/water heater/i.test(q)) return { text: "You replaced the water heater on **March 15, 2024**. The plumber charged **$1,450** (from *Home/Repairs 2024*)." };
    if (/sourdough/i.test(q)) return { text: "That smell means the starter is **hungry**. Feed it twice a day at 1:1:1 and keep it somewhere warmer." };
    return { text: "Noted." };
}

async function showHistory(): Promise<void> {
    await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 2600);
}

async function titles(): Promise<string[]> {
    const els = await browser.$$(`${k.CHAT} .local-llm-history-title`);
    const out: string[] = [];
    for (const el of els) out.push(await el.getText());
    return out;
}

describe("chattitles", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 500 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", saveChatHistory: true });
        // A chat saved by an earlier release: its title is just the start of the first question.
        await browser.executeObsidian(async ({ app }, q) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            await plugin.chatHistory.clear();
            const at = "2026-12-07T18:00:00.000Z";
            await plugin.chatHistory.save({
                version: 1, id: "20261207T180000Z-old001", title: q.slice(0, 59) + "…", createdAt: at, updatedAt: at,
                messages: [
                    { id: "u1", role: "user", content: q, timestamp: at },
                    { id: "a1", role: "assistant", content: "The **fiddle leaf fig** and the **snake plant** are root-bound.", timestamp: at },
                ],
                agentMessages: [],
            });
        }, OLD_QUESTION);
        await k.openChat();
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        await k.startRecording(OUT, "chattitles");
        await k.caption("Before: saved chats were titled with the start of the first question", 0);
        await showHistory();
        await browser.pause(1200);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-back`), 600);

        await k.caption("Ask a question as usual", 0);
        await k.ask(HEATER);
        if (!/March 15, 2024/.test(await k.lastAnswer())) throw new Error("answer missing");
        await k.caption("After the first answer, your local model names the chat in about five words", 0);
        await browser.pause(1200);
        await showHistory();
        if (!(await titles()).includes("Water heater replacement and cost")) throw new Error("no generated title: " + (await titles()).join(" | "));

        await k.caption("Another chat gets its own short title", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-new-chat-button`), 800);
        await k.ask(BREAD);
        await browser.pause(1200);
        await showHistory();
        if (!(await titles()).includes("Fixing a hungry sourdough starter")) throw new Error("no second title: " + (await titles()).join(" | "));

        await k.caption("Reopen a chat and keep going: the title stays", 0);
        const rows = await browser.$$(`${k.CHAT} .local-llm-history-item .local-llm-history-open`);
        let heater: WebdriverIO.Element | undefined;
        for (const r of rows) if ((await r.getText()).includes("Water heater")) heater = r;
        if (!heater) throw new Error("heater row missing");
        await k.click(heater, 1200);
        await k.ask("Would a tankless one have been cheaper?");
        await browser.pause(1000);
        await showHistory();
        const now = await titles();
        if (now[0] !== "Water heater replacement and cost") throw new Error("title changed: " + now.join(" | "));
        const titleRequests = llm.requests.filter((b: any) => String(b.messages?.[0]?.content ?? "").startsWith(TITLE_SYSTEM));
        if (titleRequests.length !== 2) throw new Error(`expected 2 title requests, got ${titleRequests.length}`);
        await browser.pause(2500);
        await k.caption("Titles come from the model on your own machine; nothing leaves the device", 3000);
        await k.stopRecording();
    });
});
