import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, toolResults, question, type FakeServer, type Reply } from "./fakeServer";
import * as k from "./kit";

/**
 * "Nothing leaves your device" clip for community posts: a network monitor panel
 * lists every request Obsidian makes (main process via Electron's webRequest) while
 * the chat searches and reads personal notes. The model is scripted and listens on
 * port 1234, where LM Studio would. The spec fails if any request goes anywhere else.
 *   DEMO=nothingleaves xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");

function reply(body: any): Reply {
    const q = question(body);
    const results = toolResults(body);
    if (/allergic/i.test(q)) {
        if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "allergic allergy medication" } }] };
        if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: "Health/Allergy Medications.md" } }] };
        return { text: "You're allergic to **penicillin**: it gives you hives, and your note says to tell every new doctor. For seasonal allergies you take cetirizine 10 mg in spring and fall." };
    }
    if (/emergency fund/i.test(q)) {
        if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "emergency fund target" } }] };
        if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: "Finance/Emergency Fund.md" } }] };
        return { text: "You're at **$19,500** of your **$24,000** target, $4,500 to go. At $500 a month that's about 9 more months." };
    }
    return { text: "Hello." };
}

describe("Nothing leaves your device demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { port: 1234, delayMs: 55 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: "http://localhost:1234/v1/chat/completions", model: "mock-model" });
        await browser.executeObsidian(async ({ app }) => {
            const note = app.vault.getFileByPath("Health/Allergy Medications.md");
            if (note) await app.workspace.getLeaf(false).openFile(note);
        });
        await k.openChat();
        const watching = await browser.execute(() => {
            const w = window as any;
            const panel = document.createElement("div");
            panel.id = "demo-netmon";
            panel.style.cssText = "position:fixed;left:236px;top:300px;width:560px;z-index:2147483640;pointer-events:none;background:rgba(10,10,12,.94);"
                + "color:#e5e7eb;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;border:2px solid #22c55e;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.5);overflow:hidden;";
            const head = document.createElement("div");
            head.style.cssText = "font:700 14px/1.3 system-ui,sans-serif;padding:9px 12px;background:#111827;color:#fff;";
            head.textContent = "Network monitor: every request Obsidian makes";
            const rows = document.createElement("div");
            rows.id = "demo-netmon-rows";
            rows.style.cssText = "padding:6px 12px;max-height:230px;min-height:44px;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end;";
            const foot = document.createElement("div");
            foot.id = "demo-netmon-foot";
            foot.style.cssText = "font:700 15px/1.3 system-ui,sans-serif;padding:9px 12px;border-top:1px solid #1f2937;";
            panel.append(head, rows, foot);
            document.body.appendChild(panel);
            w.__netLog = [] as Array<{ url: string; local: boolean }>;
            const draw = () => {
                const local = w.__netLog.filter((e: any) => e.local).length;
                const away = w.__netLog.length - local;
                foot.textContent = `To this computer: ${local}  ·  Anywhere else: ${away}`;
                foot.style.color = away === 0 ? "#4ade80" : "#f87171";
                panel.style.borderColor = away === 0 ? "#22c55e" : "#ef4444";
            };
            draw();
            const record = (method: string, url: string) => {
                if (!/^(https?|wss?):/i.test(url)) return;
                const u = new URL(url);
                const local = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname);
                w.__netLog.push({ url, local });
                const row = document.createElement("div");
                row.style.cssText = `white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:${local ? "#d1fae5" : "#fecaca"};`;
                row.textContent = `${local ? "✓" : "✗"} ${method.padEnd(4)} ${u.host}${u.pathname}`;
                rows.appendChild(row);
                while (rows.children.length > 10) rows.firstElementChild!.remove();
                draw();
            };
            try {
                const req = w.require;
                const remote = (() => { try { return req("@electron/remote"); } catch { return req("electron").remote; } })();
                remote.getCurrentWebContents().session.webRequest.onSendHeaders((d: any) => record(d.method ?? "GET", d.url));
                return true;
            } catch {
                return false;
            }
        });
        if (!watching) throw new Error("could not watch Electron's requests");
        await k.startRecording(OUT, "nothing-leaves-your-device");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    async function awayCount(): Promise<number> {
        return browser.execute(() => ((window as any).__netLog as Array<{ local: boolean }>).filter((e) => !e.local).length);
    }

    it("records", async function () {
        await k.caption("This panel logs every network request Obsidian makes", 2200);
        await k.ask("What am I allergic to?");
        await k.caption("It searched and read your health notes. Every request went to LM Studio on this computer", 3200);
        await k.click(browser.$(`${k.CHAT} .local-llm-new-chat-button`), 600);
        await k.ask("How close is my emergency fund to its target?");
        if (!/19,500/.test(await k.lastAnswer())) throw new Error("no answer");
        const away = await awayCount();
        if (away) throw new Error(`${away} requests went somewhere other than this computer`);
        await k.caption("Your notes never left your computer. No cloud, no account, no telemetry", 4200);
    });
});
