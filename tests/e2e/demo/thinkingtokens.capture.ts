import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const QUESTION = "How should I plan a calm week?";

const THINKING = [
    "The user wants a calm week, so the plan should be short and easy to keep.",
    "Mornings are usually the quietest time, which makes them the best place for focused work.",
    "Meetings could be grouped on two days, leaving the other three mostly open.",
    "A walk each afternoon gives the day a clear break and costs very little time.",
    "I should also suggest leaving Friday afternoon empty, so anything unfinished has a place to go.",
    "Three points are enough. More than that would make the plan feel like another chore.",
].join("\n");

/** The size part of each thought process label, without the speed. */
const sizes = () => browser.execute((chat) =>
    Array.from(document.querySelectorAll(`${chat} .local-llm-thinking-meta`)).map((el) => (el.textContent ?? "").split(" · ")[0]), k.CHAT);

function reply(body: any) {
    if (question(body).includes(QUESTION)) {
        return { thinking: THINKING, thinkingDelayMs: 50, text: "Keep it simple:\n\n1. **Focus** in the mornings\n2. **Meetings** on two days only\n3. **Friday afternoon** left empty" };
    }
    return { text: "Start with **Friday afternoon**: block it now, before anything else lands there." };
}

/**
 * The thought process shows its size in tokens, live and in a reopened chat.
 *   DEMO=thinkingtokens xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("Thought process size in tokens demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", saveChatHistory: true });
        await k.openChat();
        await k.startRecording(OUT, "thinking-tokens");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        const expected = `~${Math.ceil(THINKING.length / 4)} tokens`;
        const lastSize = async () => (await sizes()).pop();

        await k.caption("The thought process now shows its size in tokens, not characters", 1800);
        await k.ask(QUESTION, false);
        await k.caption("The count goes up while the model thinks", 0);
        await browser.waitUntil(async () => /^~\d+ tokens$/.test((await lastSize()) ?? ""), { timeout: 10000 });
        await k.turnOver();
        if ((await lastSize()) !== expected) throw new Error(`expected ${expected}, saw ${await lastSize()}`);

        await k.caption("Show and Hide still work", 400);
        const toggle = browser.$(`${k.CHAT} .local-llm-thinking-toggle`);
        await k.click(toggle, 500);
        await k.readThinking(2500);
        await k.click(toggle, 700);

        await k.caption("An answer without thinking has no thought process, as before", 300);
        await k.ask("Where do I start?");
        if ((await sizes()).length !== 1) throw new Error("only the first answer should have a thought process");
        await browser.pause(1200);

        await k.caption("A saved chat shows the same count when it is opened again", 300);
        await k.click(browser.$(`${k.CHAT} .local-llm-new-chat-button`), 900);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 1200);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-item .local-llm-history-open`), 1200);
        if ((await sizes()).join() !== expected) throw new Error(`reopened chat shows ${await sizes()}`);
        await k.pointAt(browser.$(`${k.CHAT} .local-llm-thinking-meta`));
        await browser.pause(2200);
    });
});
