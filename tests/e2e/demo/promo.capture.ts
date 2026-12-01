import { browser } from "@wdio/globals";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { startFake, toolResults, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const W = 1280, H = 720;
const ZOOM = Number(process.env.ZOOM ?? 1.3);
const JOURNAL = "Journal/2026-11-21 Argument with Sam.md";
const marks: Record<string, number> = {};
const mark = (n: string) => { marks[n] = Date.now(); };

function reply(body: any) {
    const q = question(body);
    const results = toolResults(body);
    if (/Sam/i.test(q)) {
        if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "argument with Sam" } }] };
        if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: JOURNAL } }] };
        if (!/saving for it since June/.test(results[1])) return { text: "TOOL FAILED: " + results[1].slice(0, 200) };
        return { text: "You went quiet because you were hurt: you've been saving for the lake trip since June and never told him.\n\nTry opening with that: \"I snapped because I felt unseen. I've been saving for this since June.\"" };
    }
    if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "Mom would like Christmas" } }] };
    if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: "Journal/2024-12-25 Christmas.md" } }] };
    if (!/bird feeder/.test(results[1])) return { text: "TOOL FAILED: " + results[1].slice(0, 200) };
    return { text: "A **bird feeder**. You wrote it down last Christmas, the night everyone came over and played cards until midnight." };
}

async function type(text: string): Promise<void> {
    const input = await k.chatInput();
    await input.click();
    for (let i = 0; i < text.length; i += 2) await input.addValue(text.slice(i, i + 2));
    await browser.pause(500);
}

describe("promo", function () {
    let llm: FakeServer;
    let rec: ChildProcess;

    before(async function () {
        llm = await startFake(reply, { delayMs: 70 });
        await browser.execute((w, h, z) => {
            const req = (window as any).require;
            const remote = (() => { try { return req("@electron/remote"); } catch { return req("electron").remote; } })();
            const win = remote.getCurrentWindow();
            win.unmaximize();
            win.setBounds({ x: 0, y: 0, width: w, height: h });
            req("electron").webFrame.setZoomFactor(z);
        }, W, H, ZOOM);
        await browser.pause(1000);
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", contextNotesVisible: false });
        await browser.executeObsidian(async ({ app }, p) => {
            (app as any).changeTheme?.("obsidian");
            (app.vault as any).setConfig?.("showInlineTitle", false);
            if (!app.vault.getAbstractFileByPath(p)) {
                await app.vault.create(p, [
                    "# Argument with Sam", "",
                    "Sam and I fought about the lake trip again. I snapped when he said I never plan anything.", "",
                    "Honestly I was hurt, because I've been quietly saving for it since June. I didn't tell him that. I just went quiet and left the room.", "",
                    "I hate how we left it.", "",
                ].join("\n"));
            }
            await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(p) as any);
        }, JOURNAL);
        await browser.executeObsidianCommand("private-ai:open-local-llm-chat");
        await k.chatInput().waitForClickable({ timeout: 20000 });
        await browser.executeObsidian(({ app }, z) => {
            app.workspace.leftSplit.collapse();
            const st = document.createElement("style"); st.textContent = ".status-bar{display:none!important}"; document.head.appendChild(st);
        }, ZOOM);
        const target = Math.round(1280 / ZOOM * 0.47);
        await browser.waitUntil(async () => {
            await browser.executeObsidian(({ app }, t) => { (app.workspace.rightSplit as any).setSize(t); }, target);
            await browser.pause(700);
            return browser.execute((t) => Math.abs(document.querySelector(".mod-right-split")!.getBoundingClientRect().width - t) < 3, target);
        }, { timeout: 15000, timeoutMsg: "no resize" });
        await browser.pause(1500);
        fs.mkdirSync(OUT, { recursive: true });
        rec = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-framerate", "30", "-video_size", `${W}x${H}`,
            "-draw_mouse", "0", "-i", process.env.DISPLAY!, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p",
            path.join(OUT, "promo-raw.mp4")], { stdio: ["pipe", "inherit", "inherit"] });
        mark("spawn");
        await browser.pause(5000);
    });

    after(async function () {
        mark("stop");
        rec.stdin?.write("q");
        await new Promise((r) => rec.on("exit", r));
        fs.writeFileSync(path.join(OUT, "marks.json"), JSON.stringify(marks, null, 1));
        await llm?.close();
    });

    it("records", async function () {
        mark("q1type");
        await type("I argued with Sam. Read my journal and help me plan what to say.");
        mark("q1send");
        await k.sendButton().click();
        await k.turnOver();
        mark("q1done");
        await browser.pause(2500);
        const a1 = await k.lastAnswer();
        if (!/since June/.test(a1)) throw new Error("q1: " + a1);
        await browser.executeObsidian(async ({ app }) => {
            await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath("Journal/2024-12-25 Christmas.md") as any);
        });
        await browser.$(`${k.CHAT} .local-llm-new-chat-button`).click();
        await browser.pause(1500);
        mark("q2type");
        await type("What does Mom want for Christmas?");
        mark("q2send");
        await k.sendButton().click();
        await k.turnOver();
        mark("q2done");
        await browser.pause(3000);
        const a2 = await k.lastAnswer();
        if (!/bird feeder/.test(a2)) throw new Error("q2: " + a2);
        mark("end");
    });
});
