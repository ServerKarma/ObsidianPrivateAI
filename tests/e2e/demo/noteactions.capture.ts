import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const NOTE = "Work/Q3 Planning Meeting.md";

function reply(body: any) {
    const q = question(body);
    const results = toolResults(body);
    if (q.startsWith("Summarize")) {
        if (results.length === 0) return { toolCalls: [{ name: "read_note", args: { path: NOTE } }] };
        return {
            text: "**Q3 Planning Meeting** sets three goals for the quarter:\n\n" +
                "- Move the billing service to Postgres (Priya, by September 30).\n" +
                "- Retire the old reporting dashboard.\n" +
                "- Hire two backend engineers.",
        };
    }
    if (q.startsWith("Turn")) {
        return {
            text: "Here are the tasks from that text:\n\n" +
                "- [ ] Migrate the billing service to Postgres (Priya, due 2024-09-30)\n" +
                "- [ ] Retire the legacy reporting dashboard\n" +
                "- [ ] Hire two backend engineers",
        };
    }
    if (results.length === 0) return { toolCalls: [{ name: "read_note", args: { path: NOTE } }] };
    if (results.length === 1) return { toolCalls: [{ name: "search_notes", args: { query: "billing Postgres hiring roadmap" } }] };
    return {
        text: "These notes are related to the Q3 plan:\n\n" +
            "- [[Work/API Rate Limiting Design.md]]: design work for the same backend services.\n" +
            "- [[Work/Incident Postmortem - Checkout Outage.md]]: the billing outage behind the Postgres move.\n" +
            "- [[Work/Onboarding Checklist.md]]: what the two new engineers will go through.",
    };
}

const menuItem = (title: string) => browser.$(`//div[contains(@class,"menu-item")][.//div[contains(@class,"menu-item-title") and normalize-space()="${title}"]]`);

/** Points at an element and right-clicks it for real, opening Obsidian's menu. */
async function rightClick(el: ReturnType<typeof browser.$>): Promise<void> {
    await k.pointAt(el);
    await (await el).click({ button: "right" });
    await browser.pause(1400);
}

async function pickFromMenu(title: string): Promise<void> {
    const item = menuItem(title);
    await item.waitForDisplayed({ timeout: 5000 });
    await k.click(item, 300);
}

describe("noteactions", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 50 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", contextNotesVisible: true });
        await browser.executeObsidian(async ({ app }, notePath) => {
            for (const leaf of app.workspace.getLeavesOfType("markdown")) leaf.detach();
            await app.workspace.getLeaf(true).openFile(app.vault.getFileByPath(notePath)!);
        }, NOTE);
        await k.openChat();
        // Show the note in the file list, with the Work folder open.
        await browser.executeObsidian(({ app }, notePath) => {
            const explorer = app.workspace.getLeavesOfType("file-explorer")[0]?.view as any;
            explorer?.revealInFolder?.(app.vault.getFileByPath(notePath));
        }, NOTE);
        await browser.pause(800);
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        await k.startRecording(OUT, "noteactions");
        await k.caption("Right-click in a note: Private Local AI can summarize it, find related notes, or list its tasks", 0);
        await rightClick(browser.$(".workspace-leaf-content[data-type=\"markdown\"] .cm-content .cm-line:nth-child(3)"));
        await pickFromMenu("Summarize this note");
        await k.caption("The chat opens and asks about this note", 0);
        await k.turnOver();
        await browser.pause(1500);

        await k.caption("Select some text and right-click it: the actions work on the selection", 0);
        await browser.executeObsidian(({ app }) => {
            const editor = (app.workspace.getLeavesOfType("markdown")[0].view as any).editor;
            const text = editor.getValue();
            const start = text.indexOf("- Migrate");
            editor.setSelection(editor.offsetToPos(start), editor.offsetToPos(text.trimEnd().length));
            editor.focus();
        });
        await browser.pause(1200);
        await rightClick(browser.$(".workspace-leaf-content[data-type=\"markdown\"] .cm-content .cm-line:nth-child(7)"));
        await pickFromMenu("Turn selection into tasks");
        await k.caption("A new chat starts for each action; the earlier one is kept in History", 0);
        await k.turnOver();
        await browser.pause(1500);

        await k.caption("Right-click a note in the file list too", 0);
        await rightClick(browser.$(`.nav-file-title[data-path="${NOTE}"]`));
        await pickFromMenu("Find related notes");
        await k.turnOver();
        await browser.pause(1200);
        await k.caption("Links in the answer open the related notes", 0);
        await k.click(browser.$$(`${k.CHAT} .local-llm-assistant-response a.internal-link`)[1], 2200);

        await k.caption("They are in the command palette as well", 0);
        await browser.keys(["Control", "p"]);
        await browser.pause(800);
        const prompt = browser.$(".prompt-input");
        await prompt.waitForDisplayed({ timeout: 5000 });
        for (const part of ["Private ", "Local AI: ", "this note"]) {
            await browser.keys(part.split(""));
            await browser.pause(300);
        }
        await browser.pause(2500);
        await browser.keys(["Escape"]);
        await browser.pause(600);

        await k.caption("History still lists the earlier chats", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 2500);
        await k.stopRecording();
    });
});
