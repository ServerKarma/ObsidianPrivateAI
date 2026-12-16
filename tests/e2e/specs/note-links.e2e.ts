import { browser, expect } from "@wdio/globals";
import { FakeLmStudio, startFakeLmStudio } from "../support/fakeLmStudio";

/** Note links written in an answer's text open the note when clicked, in real Obsidian. */
describe("Private Local AI note links in answers", function () {
    let llm: FakeLmStudio;
    const view = '[data-type="local-llm-chat-view"]';
    const answer = [
        "The plan is in [[Work/Q3 Planning Meeting.md]].",
        "The repair is in [the dishwasher note](Home/Dishwasher%20Repair.md).",
        "There is also [[Work/No Such Note.md]].",
    ].join("\n\n");

    before(async function () {
        llm = await startFakeLmStudio(() => ({ text: answer }));
        await browser.executeObsidian(async ({ app }, url) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            Object.assign(plugin.settings, { apiEndpoint: url, model: "mock-model" });
            await plugin.saveSettings();
        }, llm.url);
        await browser.executeObsidianCommand("private-ai:open-local-llm-chat");
        await browser.$(`${view} textarea.local-llm-input`).waitForExist({ timeout: 10000 });
        await browser.$(`${view} textarea.local-llm-input`).setValue("Where are my notes?");
        await browser.$(`${view} .local-llm-send-button`).click();
        await browser.waitUntil(async () => (await browser.$$(`${view} .local-llm-assistant-response a.internal-link`).length) === 3, {
            timeout: 20000, timeoutMsg: "answer links were not drawn",
        });
    });

    after(async function () {
        await llm?.close();
    });

    const openNotes = (): Promise<string[]> =>
        browser.executeObsidian(({ app }) =>
            app.workspace.getLeavesOfType("markdown").map((leaf) => (leaf.view as any).file?.path ?? ""));
    const noteCount = (): Promise<number> => browser.executeObsidian(({ app }) => app.vault.getMarkdownFiles().length);
    const link = (n: number) => browser.$$(`${view} .local-llm-assistant-response a.internal-link`)[n];

    it("opens a [[wikilink]] note", async function () {
        await link(0).click();
        await browser.waitUntil(async () => (await openNotes()).includes("Work/Q3 Planning Meeting.md"), {
            timeout: 5000, timeoutMsg: "wikilink did not open the note",
        });
    });

    it("opens a Markdown link note", async function () {
        await link(1).click();
        await browser.waitUntil(async () => (await openNotes()).includes("Home/Dishwasher Repair.md"), {
            timeout: 5000, timeoutMsg: "Markdown link did not open the note",
        });
    });

    it("does not create a note for a link to a missing note", async function () {
        const before = await noteCount();
        await link(2).click();
        await browser.pause(1000);
        expect(await noteCount()).toBe(before);
        expect(await browser.executeObsidian(({ app }) => !!app.vault.getFileByPath("Work/No Such Note.md"))).toBe(false);
    });
});
