import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");

/** About 12,000 characters of reasoning over 120 lines, more than the chat that froze. */
const THINKING = Array.from({ length: 120 }, (_, i) =>
    `Idea ${i + 1}: a name that ties the builder identity to the smoking and cooking notes, warm and personal.`).join("\n");

const NAMES = "Here are fifteen more names:\n\n" + Array.from({ length: 15 }, (_, i) =>
    `${i + 1}. **${["Ember & Oak", "Low and Slow", "Hearthstone", "Cedar Line", "Builder's Table"][i % 5]} ${i < 5 ? "Trust" : i < 10 ? "Family Trust" : "Legacy Trust"}**`).join("\n");

function reply(body: any) {
    const q = question(body);
    if (/more ideas/i.test(q)) return { thinking: THINKING, text: NAMES };
    if (/even more/i.test(q)) return { thinking: THINKING + "\n" + THINKING, thinkingDelayMs: 4, text: NAMES };
    return { text: "Your agenda has three items: **trusts**, **sabbatical projects** and **next steps**." };
}

const stopVisible = () => browser.execute((chat) => !!document.querySelector(`${chat} .local-llm-stop-button-visible`), k.CHAT);

/**
 * A fast model that thinks out loud for thousands of tokens used to freeze the chat for minutes:
 * every token redrew the whole message. Records the fix.
 *   DEMO=freeze xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("Chat no longer freezes demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 12 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model" });
        await k.openChat();
        await k.startRecording(OUT, "chat-no-freeze");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("Fix: a long answer with lots of thinking no longer freezes the chat", 2600);
        await k.caption("Ask for a long list: the model thinks out loud for 12,000 characters", 600);
        const started = Date.now();
        await k.ask("Can you keep coming up with more ideas?", false);
        await k.turnOver(30000);
        const seconds = ((Date.now() - started - 1200) / 1000).toFixed(1);
        if (Number(seconds) > 10) throw new Error(`turn took ${seconds}s`);
        await k.caption(`The answer lands as soon as the model is done (${seconds} s). Before the fix: over a minute`, 3400);

        await k.caption("The thought process is still there: open it to read every step", 600);
        const toggles = await browser.$$(`${k.CHAT} .local-llm-thinking-toggle`);
        await k.click(toggles[toggles.length - 1], 300);
        await k.readThinking(3500);
        await k.click(toggles[toggles.length - 1], 600);

        await k.caption("Ask for even more, then press Stop while it is still thinking", 600);
        await k.ask("Even more, please", false);
        await browser.pause(2500);
        if (!(await stopVisible())) throw new Error("finished before Stop");
        const stop = await browser.$(`${k.CHAT} .local-llm-stop-button`);
        await k.pointAt(stop);
        const pressed = Date.now();
        await stop.click();
        await browser.waitUntil(async () => !(await stopVisible()), { timeout: 3000 });
        const stopMs = Date.now() - pressed;
        await k.caption(`Stop ends it at once (${stopMs} ms), keeping what it had so far`, 3000);

        await k.caption("And the chat is ready for the next question right away", 600);
        await k.ask("What's on my agenda?");
        if (!/three items/.test(await k.lastAnswer())) throw new Error("follow-up answer missing");
        await k.caption("Done: long answers finish on time, and Stop works immediately", 2600);
    });
});
