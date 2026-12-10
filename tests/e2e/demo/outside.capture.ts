import { browser } from "@wdio/globals";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const DOWNLOADS = fs.mkdtempSync(path.join(os.tmpdir(), "Downloads-"));
const FILE = path.join(DOWNLOADS, "ai-tinkerers-demo-rankings-2026-12-04-to-10.md");
const NAME = path.basename(FILE);
const RANKINGS = [
    "# AI Tinkerers demo rankings, Dec 4 to 10",
    "",
    "1. **Offline meeting notes**: a local model that summarizes recordings on a laptop",
    "2. **Robot barista**: an arm that pulls espresso shots from a voice order",
    "3. **Receipt sorter**: photos of receipts filed into a budget sheet",
].join("\n");

/** The workspace block the plugin sends with each question, read the way a model would. */
function activeNote(body: any): string {
    const users = (body.messages ?? []).filter((m: any) => m.role === "user");
    const c = users[users.length - 1]?.content;
    const text = typeof c === "string" ? c : JSON.stringify(c ?? "");
    return /Active note: (.+?\.md)/.exec(text)?.[1] ?? "";
}

function reply(body: any) {
    const q = question(body);
    const results = toolResults(body).join("\n");
    if (/add/i.test(q)) {
        if (!results) return { toolCalls: [{ name: "append_to_note", args: { path: activeNote(body), content: "4. **Plant watering bot**" } }] };
        return { text: "I can't change that note: it's open from **outside your vault** (Downloads), so I can only read it. Move it into the vault and I can edit it." };
    }
    if (!results) return { toolCalls: [{ name: "read_note", args: { path: activeNote(body) } }] };
    if (/Robot barista/.test(results)) {
        return { text: "It ranks this week's AI Tinkerers demos: **1. Offline meeting notes**, **2. Robot barista**, **3. Receipt sorter**." };
    }
    if (/Sourdough/i.test(results)) return { text: "It's your **sourdough bread** recipe: a 1:1:1 starter feed, then a long cold proof." };
    return { text: "I couldn't read that note." };
}

/**
 * A note opened in Obsidian from outside the vault (as when you double-click a file in Downloads).
 *   DEMO=outside xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
describe("outside", function () {
    let llm: FakeServer;

    before(async function () {
        fs.writeFileSync(FILE, RANKINGS);
        llm = await startFake(reply, { delayMs: 400 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", allowNoteChanges: true });
        await browser.executeObsidian(async ({ app }) => {
            const f = app.vault.getFileByPath("Recipes/Sourdough Bread.md");
            if (f) await app.workspace.getLeaf(false).openFile(f);
        });
        await k.openChat();
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
        fs.rmSync(DOWNLOADS, { recursive: true, force: true });
    });

    it("records", async function () {
        await k.startRecording(OUT, "outside-vault-note");
        await k.caption("Open a Markdown file from Downloads in Obsidian. It isn't in the vault", 600);
        // The same call Obsidian makes when the OS hands it a file (double-click, "Open with").
        await browser.execute((p) => (window as any).OBS_OPEN_FILE(p), FILE);
        await browser.waitUntil(async () => browser.executeObsidian(({ app }, n) =>
            app.workspace.getActiveFile()?.name === n, NAME), { timeout: 10000, timeoutMsg: "outside file did not open" });
        await browser.pause(1800);

        await k.caption("Ask about the note in front of you", 0);
        await k.ask("What is this note about?");
        const answer = await k.lastAnswer();
        if (!/Robot barista/.test(answer)) throw new Error("outside note not read: " + answer);
        const read = llm.requests.map((b) => toolResults(b).join("\n")).join("\n");
        if (!read.includes("opened from outside the vault, read from its open tab")) throw new Error("unexpected tool result: " + read);
        await k.caption("The agent reads it from the open tab, without searching the vault for it", 3200);

        await k.caption("It can only read it: changes need the note to be in the vault", 0);
        await k.ask("Add a fourth demo to it: plant watering bot");
        if (!/outside your vault/.test(await k.lastAnswer())) throw new Error("no clear refusal");
        if (fs.readFileSync(FILE, "utf8") !== RANKINGS) throw new Error("outside file changed");
        await browser.pause(2600);

        await k.caption("Notes in the vault work as before", 600);
        const tab = await browser.$('.workspace-tab-header[aria-label="Sourdough Bread"]');
        await k.click(tab, 1000);
        await k.ask("What is this note about?");
        if (!/sourdough/i.test(await k.lastAnswer())) throw new Error("vault note not read");
        await k.caption("Done: notes opened from outside the vault are read from the window, never searched for", 3000);
    });
});
