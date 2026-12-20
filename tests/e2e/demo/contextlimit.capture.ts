import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, question, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const MODEL = "gemma4:e4b";
const NOTE = "Health/Running Training Plan.md";

/** A long week-by-week plan, so a few answers fill most of a 16k-token context. */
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

const summaries: string[] = [];

function reply(body: any) {
    const system = String(body.messages?.[0]?.content ?? "");
    if (/You name saved chats/.test(system)) return { text: "Half marathon training plan" };
    if (/You condense a chat/.test(system)) {
        summaries.push(String(body.messages?.[1]?.content ?? ""));
        return { text: "- The user is training for a half marathon, goal 1:55 (from [[Running Training Plan]]).\n- I wrote weeks 1 to 8 of a plan: tempo Tuesdays, easy Thursdays, long Sundays adding a mile a week.\n- The left knee is the risk: back off when it aches." };
    }
    const q = question(body);
    if (toolResults(body).length === 0 && /plan/i.test(q) && !/remember|summary/i.test(q)) {
        return { toolCalls: [{ name: "read_note", args: { path: NOTE } }] };
    }
    if (/weeks 1/i.test(q)) return { text: `Here is the start of your plan, built from your note:\n\n${weekPlan(1, 4)}` };
    if (/weeks 5/i.test(q)) return { text: `Weeks 5 to 8:\n\n${weekPlan(5, 8)}` };
    if (/weeks 9/i.test(q)) return { text: `Weeks 9 to 12:\n\n${weekPlan(9, 12)}` };
    if (/taper/i.test(q)) return { text: `Race week and taper:\n\n${weekPlan(13, 14)}` };
    if (/goal time/i.test(q)) return { text: "Your goal is **1:55** for the half marathon." };
    return { text: "Your goal is 1:55, and the plan keeps the long run on Sundays." };
}

const notice = () => browser.$(`${k.CHAT} .local-llm-context-notice`);
const noticeState = () => browser.execute((chat) => {
    const el = document.querySelector(`${chat} .local-llm-context-notice`);
    if (!el || el.classList.contains("local-llm-hidden")) return "hidden";
    return `${["is-error", "is-warning", "is-info"].find((c) => el.classList.contains(c)) ?? "?"}: ${el.textContent}`;
}, k.CHAT);

/**
 * The chat warns when the model's context is nearly full, summarizes older messages with the local
 * model to make room, and offers a new chat.
 *   DEMO=contextlimit xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("Context limit warning demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { kind: "ollama", delayMs: 4, ollamaModels: [{ name: MODEL, size: 9_600_000_000, capabilities: ["completion", "tools"] }] });
        llm.load(MODEL, 12288);
        await k.setupWindow();
        await k.setSettings({ serverType: "ollama", apiEndpoint: llm.url, model: undefined });
        await k.openChat();
        await k.startRecording(OUT, "context-limit");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.caption(`New: the chat warns when it nears the model's context limit or when the model's context is short`, 2800);
        await k.ask("Make me a half marathon plan from my running note. Start with weeks 1 to 4.");
        if (!(await noticeState()).startsWith("is-warning: gemma4:e4b is running with a 12,288-token context")) throw new Error(`no small-context notice: ${await noticeState()}`);
        await k.pointAt(notice());
        await k.caption("This model runs with a short 12k context: the chat says so, and how to give it more room", 3600);
        await k.ask("Now weeks 5 to 8 of the plan, same detail.");
        await k.ask("Now weeks 9 to 12 of the plan.");
        if (!(await noticeState()).startsWith("is-warning")) throw new Error(`no near-limit warning: ${await noticeState()}`);
        await k.pointAt(notice());
        await k.caption("The chat is close to the limit: a warning says so, before answers go off track", 3600);

        await k.caption("Keep going: older messages are summarized by the same local model to make room", 800);
        await k.ask("And the taper and race week of the plan, please.", false);
        await k.readThinking(3000);
        await k.turnOver();
        if (summaries.length === 0) throw new Error("nothing was summarized");
        await k.pointAt(notice());
        await k.caption("The chat says older messages were summarized; the newest stay word for word", 3200);

        await k.ask("What's my goal time again?");
        if (!/1:55/.test(await k.lastAnswer())) throw new Error("follow-up lost the goal time");
        const last = llm.requests.filter((b) => b.stream).pop();
        if (!JSON.stringify(last.messages).includes("Summary of the earlier part")) throw new Error("summary not sent");
        await k.caption("The model still knows the goal time from the summary", 2400);

        await k.caption("New chat starts fresh and clears the notice", 600);
        const button = await browser.$(`${k.CHAT} .local-llm-new-chat-button`);
        await k.click(button, 1200);
        if ((await noticeState()) !== "hidden") throw new Error("notice stayed after New chat");
        await k.ask("What's my goal time?");
        await k.caption("Done: context warnings and summaries, all on the local model", 2600);
    });
});
