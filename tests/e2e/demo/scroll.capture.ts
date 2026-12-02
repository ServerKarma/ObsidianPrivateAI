import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");

const LONG = Array.from({ length: 30 }, (_, i) =>
    `**Step ${i + 1}.** ${[
        "Feed the starter the night before so it is bubbly and doubled by morning.",
        "Mix flour and water, then rest the dough for an hour before adding salt.",
        "Fold the dough every thirty minutes for the first two hours of bulk rise.",
        "Shape gently, keeping the surface taut, and proof it in the fridge overnight.",
    ][i % 4]}`).join("\n\n");

function reply(body: any) {
    if (/step by step/i.test(question(body))) return { text: LONG };
    return { text: "Your sourdough recipe uses **75% hydration**." };
}

const messages = () => browser.$(`${k.CHAT} .local-llm-messages`);
const scrollState = () => browser.execute((chat) => {
    const el = document.querySelector(`${chat} .local-llm-messages`) as HTMLElement;
    return { top: Math.round(el.scrollTop), bottom: Math.round(el.scrollHeight - el.clientHeight) };
}, k.CHAT);
const streaming = () => browser.execute((chat) => !!document.querySelector(`${chat} .local-llm-stop-button-visible`), k.CHAT);

/** A real mouse-wheel scroll over the chat. */
async function wheel(deltaY: number): Promise<void> {
    await browser.action("wheel").scroll({ origin: await messages(), deltaY, duration: 300 }).perform();
    await browser.pause(500);
}

describe("Scroll while answering demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 55 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model" });
        await k.openChat();
        await k.startRecording(OUT, "scroll-while-answering");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("Fix: you can scroll up while the AI is still answering", 2400);
        await k.ask("What hydration is my sourdough?");

        await k.caption("Ask for a long answer. At the bottom, the chat follows the answer as it streams", 1200);
        await k.ask("Walk me through my sourdough process step by step", false);
        await browser.pause(3500);
        let s = await scrollState();
        if (s.bottom - s.top > 30) throw new Error(`not following: ${JSON.stringify(s)}`);

        await k.caption("Scroll up mid-answer: the view stays where you put it", 600);
        await k.pointAt(messages());
        await wheel(-500);
        await wheel(-500);
        const parked = (await scrollState()).top;
        await browser.pause(3500);
        s = await scrollState();
        if (!(await streaming())) throw new Error("answer finished too early for the demo");
        if (Math.abs(s.top - parked) > 2) throw new Error(`view moved while scrolled up: ${parked} -> ${s.top}`);

        await k.caption("Scroll back to the bottom: following picks up again", 600);
        await wheel(4000);
        await browser.pause(3000);
        s = await scrollState();
        if (s.bottom - s.top > 30) throw new Error(`did not resume following: ${JSON.stringify(s)}`);

        await k.caption("Scroll up again and let it finish: no jump to the bottom at the end", 600);
        await wheel(-600);
        const parkedAgain = (await scrollState()).top;
        await k.turnOver();
        s = await scrollState();
        if (Math.abs(s.top - parkedAgain) > 2) throw new Error(`jumped at the end: ${parkedAgain} -> ${s.top}`);
        if (!/Step 30/.test(await k.lastAnswer())) throw new Error("answer incomplete");
        await browser.pause(800);

        await k.caption("Sending a new question brings you back down to it", 600);
        await k.ask("What hydration is my sourdough?");
        s = await scrollState();
        if (s.bottom - s.top > 30) throw new Error(`new question not in view: ${JSON.stringify(s)}`);
        await k.caption("Done: follow the answer at the bottom, or scroll up and read in peace", 2600);
    });
});
