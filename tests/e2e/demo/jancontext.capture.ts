import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, question, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const NOTE = "Health/Running Training Plan.md";

/** Long enough that three answers go well past 8k tokens. */
function weekPlan(from: number, to: number): string {
    const weeks = [];
    for (let w = from; w <= to; w++) {
        weeks.push(`**Week ${w}**\n- Tuesday: tempo intervals, ${3 + (w % 4)} x 800 m at goal pace with 400 m easy jogs between, plus a 15 minute warm up and cool down.\n` +
            `- Thursday: easy ${4 + (w % 3)} miles at conversational pace; keep the heart rate low and stop if the left knee aches.\n` +
            `- Sunday: long run of ${6 + w} miles, the last two at half marathon pace if the legs feel fresh. Eat a gel every 45 minutes.\n` +
            `- Rest days: mobility, ten minutes of the physical therapy exercises, and an early night.\n` +
            `- Strength: two short sessions of squats, lunges, calf raises and planks, three sets of twelve, on Monday and Friday.\n` +
            `- Food: carbs the night before the long run, a protein snack within half an hour after, and water with electrolytes on hot days.\n` +
            `- Sleep: aim for eight hours; if the sleep log shows less than six two nights in a row, swap Tuesday's intervals for an easy run.\n` +
            `- Knee check: after each run, rate the left knee from 0 to 10. Above 3, ice it, skip the next hard session, and do the band exercises instead.\n` +
            `- Why this week: it builds on week ${Math.max(1, w - 1)} by adding a little distance, never more than ten percent, so the legs adapt without getting hurt. ` +
            `The tempo work teaches goal pace, the easy run keeps the mileage up without stress, and the long run builds the endurance for the last few miles of the race.`);
    }
    return weeks.join("\n\n");
}

let summaries = 0;

function reply(body: any) {
    const system = String(body.messages?.[0]?.content ?? "");
    if (/You name saved chats/.test(system)) return { text: "Half marathon training plan" };
    if (/You condense a chat/.test(system)) {
        summaries++;
        return { text: "- The user is training for a half marathon, goal 1:55 (from [[Running Training Plan]]).\n- I wrote weeks 1 to 18 of a plan: tempo Tuesdays, easy Thursdays, long Sundays." };
    }
    const q = question(body);
    if (/weeks 1 /i.test(q)) {
        if (toolResults(body).length === 0) return { toolCalls: [{ name: "read_note", args: { path: NOTE } }] };
        return { text: `Here is the start of your plan, built from your note:\n\n${weekPlan(1, 6)}` };
    }
    if (/weeks 7/i.test(q)) return { text: `Weeks 7 to 12:\n\n${weekPlan(7, 12)}` };
    if (/weeks 13/i.test(q)) return { text: `Weeks 13 to 18:\n\n${weekPlan(13, 18)}` };
    return { text: "Your goal is **1:55** for the half marathon, and week 1 starts with tempo intervals on Tuesday." };
}

const notice = () => browser.$(`${k.CHAT} .local-llm-context-notice`);
const noticeState = () => browser.execute((chat) => {
    const el = document.querySelector(`${chat} .local-llm-context-notice`);
    if (!el || el.classList.contains("local-llm-hidden")) return "hidden";
    return el.textContent ?? "";
}, k.CHAT);

async function expectNoNotice(when: string): Promise<void> {
    const state = await noticeState();
    if (state !== "hidden") throw new Error(`context notice ${when}: ${state}`);
}

/**
 * Jan doesn't report the model's context length (issue #131): the chat is no longer held to an
 * assumed 8k, and when the server refuses a request the real limit is learned and the chat goes on.
 *   DEMO=jancontext xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("Jan context length demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 1, contextLimit: 32768 });
        await k.setupWindow();
        await k.setSettings({ serverType: "jan", apiEndpoint: llm.url, model: "mock-model" });
        await k.openChat();
        await k.startRecording(OUT, "jan-context");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("Jan, with the model loaded at a 32k context. Jan doesn't tell the plugin that number", 3000);
        await k.ask("Make me a half marathon plan from my running note. Start with weeks 1 to 6.");
        await expectNoNotice("after the first question");
        await k.caption("No 8,192-token warning at the start of a chat any more", 2600);
        await k.ask("Now weeks 7 to 12 of the plan, same detail.");
        await k.ask("Now weeks 13 to 18 of the plan.");
        await k.ask("What's my goal time, and how does week 1 start?");
        await expectNoNotice("in a long chat");
        const last = llm.requests.filter((b) => b.stream).pop();
        if (summaries || llm.refused || !JSON.stringify(last.messages).includes("**Week 1**")) throw new Error("the chat was not sent whole");
        const tokens = Math.ceil(JSON.stringify(last).length / 3);
        if (tokens <= 8192) throw new Error(`the chat is only about ${tokens} tokens`);
        await k.caption("The chat is past 8k tokens and still sent whole: nothing summarized or left out", 3400);

        llm.setContextLimit(8192);
        await k.caption("Now the same model really is limited to 8k, so Jan refuses the next request", 2800);
        await k.ask("Remind me of my goal time?");
        if (llm.refused !== 1 || summaries !== 1) throw new Error(`refused ${llm.refused}, summarized ${summaries}`);
        if (!/1:55/.test(await k.lastAnswer())) throw new Error("no answer after the refusal");
        await k.pointAt(notice());
        await k.caption("The plugin reads the real limit from Jan's reply, summarizes, and still answers", 3600);

        await k.click(await browser.$(`${k.CHAT} .local-llm-new-chat-button`), 1000);
        await expectNoNotice("after New chat");
        await k.ask("What's my goal time?");
        await k.caption("New chat still starts fresh", 2200);
    });
});
