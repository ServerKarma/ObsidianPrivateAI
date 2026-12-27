import { browser, expect } from "@wdio/globals";
import { FakeLmStudio, startFakeLmStudio } from "../support/fakeLmStudio";

/** "Ask about this note" commands and menu items open the chat with a question about the note, in real Obsidian. */
describe("Private Local AI ask about this note", function () {
    let llm: FakeLmStudio;
    const view = '[data-type="local-llm-chat-view"]';
    const notePath = "Work/Q3 Planning Meeting.md";

    before(async function () {
        llm = await startFakeLmStudio(() => ({ text: "Here is what that note says." }));
        await browser.executeObsidian(async ({ app }, url) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            Object.assign(plugin.settings, { apiEndpoint: url, model: "mock-model" });
            await plugin.saveSettings();
        }, llm.url);
    });

    after(async function () {
        await llm?.close();
    });

    const lastUserText = (): string => {
        const last = llm.requests[llm.requests.length - 1];
        const users = (last?.messages ?? []).filter((m: any) => m.role === "user");
        const content = users[users.length - 1]?.content;
        if (typeof content === "string") return content;
        return (content ?? []).map((part: any) => part.text ?? "").join("");
    };

    /** Opens the note in a tab and focuses it, as when the user is reading it. */
    const focusNote = () => browser.executeObsidian(async ({ app, obsidian }, path) => {
        let leaf = app.workspace.getLeavesOfType("markdown").find((l) => (l.view as any).file?.path === path);
        if (!leaf) {
            leaf = app.workspace.getLeaf(true);
            await leaf.openFile(app.vault.getFileByPath(path)!);
        }
        app.workspace.setActiveLeaf(leaf, { focus: true });
        return !!app.workspace.getActiveViewOfType(obsidian.MarkdownView);
    }, notePath);
    const runCommand = (id: string) => browser.executeObsidian(({ app }, cmd) => (app as any).commands.executeCommandById(cmd) as boolean, id);

    it("summarizes the open note from the command palette", async function () {
        expect(await focusNote()).toBe(true);
        expect(await runCommand("private-ai:ask-summarize")).toBe(true);
        await browser.waitUntil(async () => lastUserText().includes(`Summarize the note "${notePath}"`), {
            timeout: 20000, timeoutMsg: "the summarize question was not sent",
        });
        await browser.$(`${view} .local-llm-assistant-response`).waitForExist({ timeout: 20000 });
    });

    it("asks about the selected text in a new chat", async function () {
        const before = llm.requests.length;
        expect(await focusNote()).toBe(true);
        const selected = await browser.executeObsidian(({ app }) => {
            const editor = app.workspace.activeEditor!.editor!;
            const start = Math.max(0, editor.getValue().indexOf("##"));
            editor.setSelection(editor.offsetToPos(start), editor.offsetToPos(start + 60));
            return editor.getSelection();
        });
        expect(await runCommand("private-ai:ask-tasks")).toBe(true);
        await browser.waitUntil(async () => llm.requests.length > before && lastUserText().includes("into a list of tasks"), {
            timeout: 20000, timeoutMsg: "the tasks question was not sent",
        });
        const text = lastUserText();
        expect(text).toContain(selected.trim());
        expect(text).toContain(`from the note "${notePath}"`);
        // The earlier chat was put aside: the agent got only this question.
        const last = llm.requests[llm.requests.length - 1];
        expect(last.messages.filter((m: any) => m.role === "user").length).toBe(1);
    });

    it("lists the actions in the file menu", async function () {
        const titles = await browser.executeObsidian(({ app }, path) => {
            const file = app.vault.getFileByPath(path)!;
            const items: string[] = [];
            const menu: any = {
                addItem: (cb: (item: any) => void) => {
                    const item: any = {};
                    for (const m of ["setIcon", "setSection", "onClick"]) item[m] = () => item;
                    item.setTitle = (t: string) => { items.push(t); return item; };
                    cb(item);
                    return menu;
                },
            };
            app.workspace.trigger("file-menu", menu, file, "file-explorer");
            return items;
        }, notePath);
        expect(titles).toEqual(expect.arrayContaining(["Summarize this note", "Find related notes", "Turn this note into tasks"]));
    });
});
