import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, toolResults, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

/**
 * Click-through after the Obsidian review fixes: chat with a vault tool, Copy, a note change
 * through the confirm dialog, a "/" prompt template, the history list, and the settings tab
 * (now declarative, so Obsidian's settings search finds it).
 * Run: DEMO=review xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const LIST = "Home/Shopping List.md";

describe("Review fixes demo", function () {
    let lm: FakeServer;

    before(async function () {
        lm = await startFake((body) => {
            const q = question(body);
            const results = toolResults(body);
            if (/shopping list/i.test(q)) {
                if (results.length === 0) return { toolCalls: [{ name: "create_note", args: { path: LIST, content: "# Shopping list\n\n- [ ] Oil filter\n- [ ] 0W-20 oil, 5 qt\n- [ ] Wiper blades\n" } }] };
                return { text: `Done: I created **${LIST}** with three items.` };
            }
            if (/oil change/i.test(q)) {
                if (results.length === 0) return { toolCalls: [{ name: "grep_notes", args: { pattern: "oil change", folder: "Cars" } }] };
                return { text: "Your last oil change was on **2024-10-12** at 48,210 miles. The next one is due around 55,000 miles." };
            }
            return { text: "Here is a short summary of this week's notes: car maintenance is due soon, and the garden calendar says plant garlic in October." };
        }, { port: 1234, delayMs: 35 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: "http://localhost:1234/v1/chat/completions", model: undefined, allowNoteChanges: true, maxToolRounds: 8 });
        await browser.executeObsidian(async ({ app }, list) => {
            const old = app.vault.getAbstractFileByPath(list);
            if (old) await app.fileManager.trashFile(old);
            if (!app.vault.getAbstractFileByPath("Prompts")) await app.vault.createFolder("Prompts");
            if (!app.vault.getAbstractFileByPath("Prompts/Weekly summary.md")) await app.vault.create("Prompts/Weekly summary.md", "Summarize what I wrote this week in five bullets.");
            const plugin = (app as unknown as { plugins: { plugins: Record<string, { promptTemplates: { load(): Promise<void> } }> } }).plugins.plugins["private-ai"];
            await plugin.promptTemplates.load();
        }, LIST);
        await k.openChat();
        await k.startRecording(OUT, "review-fixes");
    });

    after(async function () {
        await k.stopRecording();
        await lm?.close();
    });

    it("records", async function () {
        const last = () => browser.$(`${k.CHAT} .local-llm-message-assistant:last-of-type .local-llm-assistant-response`);
        await k.caption("After the Obsidian review fixes: chat, Copy, note changes, templates, history and settings", 3200);

        await k.caption("Chat with a vault tool (grep_notes, through the built-in MCP server)");
        await k.ask("When was my Honda's last oil change?");
        await k.pointAt(last());
        await browser.pause(1500);
        await k.caption("Copy the answer");
        await k.click(browser.$(`${k.CHAT} .local-llm-message-assistant:last-of-type .local-llm-copy-button`), 1200);

        await k.caption("A note change still asks first: the confirm dialog");
        await k.ask("Make me a shopping list for the oil change", false);
        const allow = browser.$('[data-testid="confirm-change-allow"]');
        await allow.waitForDisplayed({ timeout: 20000 });
        await browser.pause(1800);
        await k.click(allow, 600);
        await k.turnOver();
        await k.pointAt(last());
        await browser.pause(1500);

        await k.caption("Type / for a prompt template");
        await k.click(k.chatInput(), 300);
        await browser.keys(["/", "w"]);
        await browser.pause(1500);
        await browser.keys("Enter");
        await browser.pause(900);
        await browser.keys("Enter");
        await k.turnOver();
        await browser.pause(1200);

        await k.caption("Saved chats are in History");
        await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 1800);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 600);

        await k.caption("Settings: the same options, now built the way Obsidian 1.13+ expects");
        await k.openPluginSettings();
        await browser.pause(1500);
        await k.pick("Local server", "Ollama");
        await k.caption("Picking Ollama still switches the endpoint");
        await k.pointAt(await k.settingControl("API endpoint", "input"));
        await browser.pause(1500);
        await k.pick("Local server", "LM Studio");
        await k.caption("Scroll through the rest: agent, history, templates, excluded files, images, support");
        await browser.execute(() => {
            const pane = document.querySelector(".vertical-tab-content");
            pane?.scrollBy({ top: 520, behavior: "smooth" });
        });
        await browser.pause(2200);
        await browser.execute(() => {
            const pane = document.querySelector(".vertical-tab-content");
            pane?.scrollBy({ top: 900, behavior: "smooth" });
        });
        await browser.pause(2200);
        await k.closeSettings();
        await k.caption("Everything works as before", 2200);
    });
});
