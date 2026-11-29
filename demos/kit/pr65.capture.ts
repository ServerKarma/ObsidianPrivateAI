import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, toolResults, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "demo-out");

function reply(body: any) {
    const q = question(body).trim();
    const results = toolResults(body);
    if (/open task/i.test(q)) return { text: `Received: "${q}" (scripted reply).` };
    if (/Summarize this note/i.test(q)) return { text: `Received: "${q}" (scripted reply).` };
    if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "water heater replaced" } }] };
    return { text: "You replaced the water heater on **2024-03-15**." };
}

const menuNames = (): Promise<string[]> => browser.execute(
    (chat) => [...document.querySelectorAll(`${chat} .local-llm-template-menu-visible .local-llm-template-name`)].map((e) => e.textContent ?? ""), k.CHAT);

async function keys(text: string): Promise<void> {
    for (const ch of text) { await browser.keys(ch); await browser.pause(180); }
}

describe("PR 65 demo: / prompt templates", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 80 });
        await k.setupWindow();
        await k.setSettings({
            apiEndpoint: llm.url, model: "mock-model", contextNotesVisible: true,
            promptTemplatesFolder: "Prompts",
        });
        await browser.executeObsidian(async ({ app }) => {
            if (!app.vault.getAbstractFileByPath("Prompts")) await app.vault.createFolder("Prompts");
            if (!app.vault.getFileByPath("Prompts/summarize.md")) await app.vault.create("Prompts/summarize.md", "Summarize this note in five bullet points.\n");
            await (app as any).plugins.plugins["private-ai"].promptTemplates.load();
            await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath("Home/Garden Planting Calendar.md") as any);
        });
        await k.openChat();
        await k.startRecording(OUT, "pr65-prompt-templates");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("PR #65: prompt templates are now notes in a Prompts folder, managed in their own window", 2800);
        await k.caption("Settings, then Private AI: Prompt templates has a Manage templates button and a folder setting");
        await k.openPluginSettings();
        const manage = browser.$("//button[normalize-space()='Manage templates']");
        await manage.scrollIntoView({ block: "center" });
        await browser.pause(600);
        await k.pointAt(browser.$("//div[contains(@class,'setting-item-name')][normalize-space()='Templates folder']"));
        await browser.pause(1500);
        await k.caption("Click Manage templates to open the templates window");
        await k.click(manage, 1200);
        await browser.$(".local-llm-templates-modal").waitForExist({ timeout: 5000 });
        await k.pointAt(browser.$(".local-llm-templates-folder"));
        await k.caption("Each template is a note in Prompts/ in your vault. Click New template", 2200);
        await k.click(browser.$(".local-llm-templates-add"), 800);
        await k.caption("The name (spaces become dashes) is the note's name, the text is its body. Saved as you type");
        await k.typeInto(browser.$(".local-llm-templates-name"), "open tasks");
        await k.typeInto(browser.$(".local-llm-templates-prompt"), "List every open task in my notes.");
        await browser.pause(1200);

        await k.caption("Click a template in the list to edit it");
        await k.click(browser.$("//*[contains(@class,'local-llm-templates-item-name')][normalize-space()='/summarize']"), 1500);

        await k.caption("Delete moves the note to the trash. Here a scratch template is added and deleted");
        await k.click(browser.$(".local-llm-templates-add"), 400);
        await k.typeInto(browser.$(".local-llm-templates-name"), "scratch");
        await k.typeInto(browser.$(".local-llm-templates-prompt"), "Draft");
        await browser.pause(800);
        await k.click(browser.$(".local-llm-templates-delete"), 1200);

        await k.caption("Close the window and settings");
        await k.click(browser.$(".local-llm-templates-modal .modal-header-button, .local-llm-templates-modal .modal-close-button"), 1000);
        await k.closeSettings();

        await k.caption("The templates are ordinary notes in the Prompts folder");
        const folder = browser.$("(//div[contains(@class,'workspace-leaf-content')][@data-type='file-explorer']//div[contains(@class,'nav-folder-title')][normalize-space()='Prompts'])[1]");
        await folder.waitForExist({ timeout: 5000 });
        await k.click(folder, 1800);

        await k.caption("In the chat box, type / and your templates pop up. Type to narrow, Enter to pick");
        await k.click(k.chatInput(), 300);
        await keys("/");
        await browser.waitUntil(async () => (await menuNames()).length === 2, { timeout: 5000, timeoutMsg: "the / menu never opened" });
        await browser.pause(1200);
        await keys("op");
        await browser.waitUntil(async () => (await menuNames()).length === 1, { timeout: 5000 });
        await browser.pause(800);
        await browser.keys("Enter");
        await k.caption("Enter fills in the text without sending, so you can edit it, then Enter sends");
        if ((await k.chatInput().getValue()) !== "List every open task in my notes.") throw new Error("template text not filled in");
        await browser.keys("End");
        await keys(" Group by folder.");
        await browser.pause(600);
        await browser.keys("Enter");
        await k.turnOver();
        await browser.pause(800);

        await k.caption("The / menu also has a Manage templates line. Open as note edits a template in the editor");
        await k.click(k.chatInput(), 300);
        await keys("/");
        await browser.waitUntil(async () => (await menuNames()).length === 2, { timeout: 5000 });
        await browser.pause(600);
        await k.click(browser.$(`${k.CHAT} .local-llm-template-manage`), 1200);
        await browser.$(".local-llm-templates-modal").waitForExist({ timeout: 5000 });
        await k.click(browser.$("//*[contains(@class,'local-llm-templates-item-name')][normalize-space()='/open-tasks']"), 800);
        await k.click(browser.$("//button[normalize-space()='Open as note']"), 1500);
        await k.caption("Edit the note like any other: here \"Include due dates.\" is added");
        const editor = browser.$(".workspace-leaf.mod-active .cm-content");
        await k.click(editor, 300);
        await browser.keys(["Control", "End"]);
        await browser.keys("Backspace");
        await keys(" Include due dates.");
        await browser.pause(1500);

        await k.caption("The / menu picks up the edit straight away");
        await k.click(k.chatInput(), 300);
        await keys("/op");
        await browser.waitUntil(async () => (await menuNames()).length === 1, { timeout: 5000 });
        await browser.pause(800);
        await browser.keys("Enter");
        if (!(await k.chatInput().getValue()).includes("Include due dates.")) throw new Error("edit not picked up");
        await browser.pause(1200);
        await browser.keys("Enter");
        await k.turnOver();

        await k.caption("Normal questions work as before");
        await k.ask("When did I replace the water heater?");
        await browser.pause(1500);
        await k.caption("Done: templates are notes in Prompts/, managed in their own window or the editor, picked with /", 3000);
    });
});
