import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const FAST = "How should I plan a calm week?";
const SLOW = "Which of my notes mention planning?";

const THINKING = [
    "The user wants a calm week, so the plan should be short and easy to keep.",
    "Mornings are usually the quietest time, which makes them the best place for focused work.",
    "Meetings could be grouped on two days, leaving the other three mostly open.",
    "I should also suggest leaving Friday afternoon empty, so anything unfinished has a place to go.",
].join("\n");

function reply(body: any) {
    const q = question(body);
    if (q.includes(FAST)) {
        return { thinking: THINKING, thinkingDelayMs: 40, text: "Focus in the **mornings**, group meetings on **two days**, and leave **Friday afternoon** empty." };
    }
    if (toolResults(body).length === 0) {
        return { thinking: "I should search the notes for planning first.", thinkingDelayMs: 160, toolCalls: [{ name: "search_notes", args: { query: "planning" } }] };
    }
    return { thinking: "The search came back, so I can answer from it now.", thinkingDelayMs: 160, text: "I searched your vault for planning notes. Ask me to open any of them." };
}

const sizes = () => browser.execute((chat) =>
    Array.from(document.querySelectorAll(`${chat} .local-llm-thinking-meta`)).map((el) => el.textContent ?? ""), k.CHAT);

/** The speed at the end of the newest thought process label, checked to be there. */
async function lastSpeed(): Promise<number> {
    const label = (await sizes()).pop() ?? "";
    const speed = /^~[\d,]+ tokens · ~([\d.]+) tok\/s$/.exec(label);
    if (!speed) throw new Error(`no speed in "${label}"`);
    return Number(speed[1]);
}

/**
 * The thought process shows the model's speed next to its size, live and in a reopened chat.
 *   DEMO=tokenspeed xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("Tokens per second demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", saveChatHistory: true });
        await k.openChat();
        await k.startRecording(OUT, "tokens-per-second");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("The thought process now shows tokens per second too", 1800);
        await k.ask(FAST, false);
        await k.caption("Size and speed update while the model writes", 0);
        await k.turnOver();
        const fast = await lastSpeed();
        await k.pointAt(browser.$(`${k.CHAT} .local-llm-thinking-meta`));
        await browser.pause(1500);

        await k.caption("Show and Hide still work", 300);
        const toggle = browser.$(`${k.CHAT} .local-llm-thinking-toggle`);
        await k.click(toggle, 500);
        await k.readThinking(2200);
        await k.click(toggle, 600);

        await k.caption("A slower model shows a lower speed; waiting for a search isn't counted", 300);
        await k.ask(SLOW);
        const slow = await lastSpeed();
        if (slow >= fast) throw new Error(`slow answer shows ${slow}, fast one ${fast}`);
        await browser.pause(1800);

        await k.caption("A saved chat keeps both numbers", 300);
        const before = (await sizes()).join();
        await k.click(browser.$(`${k.CHAT} .local-llm-new-chat-button`), 900);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 1200);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-item .local-llm-history-open`), 1200);
        if ((await sizes()).join() !== before) throw new Error(`reopened chat shows ${await sizes()}, not ${before}`);
        console.log(`labels: ${before}`);

        await k.caption("It fits a narrow sidebar as well", 0);
        await browser.executeObsidian(({ app }) => (app.workspace.rightSplit as any).setSize(300));
        await browser.pause(800);
        const cut = await browser.execute((chat) => Array.from(document.querySelectorAll(`${chat} .local-llm-thinking-container`))
            .some((box) => box.querySelector(".local-llm-thinking-toggle")!.getBoundingClientRect().right > box.getBoundingClientRect().right), k.CHAT);
        if (cut) throw new Error("the Show button is cut off in a narrow sidebar");
        await browser.pause(1700);
    });
});
