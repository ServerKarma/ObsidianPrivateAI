import { browser, expect } from "@wdio/globals";
import { FakeLmStudio, lastUserText, startFakeLmStudio } from "../support/fakeLmStudio";

/** Saved chats: the History button lists them and reopens one with its messages, in real Obsidian. */
describe("Private Local AI chat history", function () {
    let llm: FakeLmStudio;
    const view = '[data-type="local-llm-chat-view"]';
    const question = "Remember the history-eval-marker please";
    // The short title the (scripted) local model gives the chat after its first answer.
    const title = "History eval marker";

    before(async function () {
        llm = await startFakeLmStudio((body) => {
            const asked = (lastUserText(body).split("User question: ").pop() ?? "").trim();
            // The second turn of a reopened chat must still see the first question.
            const all = JSON.stringify(body.messages ?? []);
            if (/what did I ask/i.test(asked)) return { text: all.includes("history-eval-marker") ? "You asked about history-eval-marker." : "I don't know." };
            return { text: `Noted: ${asked}` };
        }, { title: () => `"${title}."` });
        await browser.executeObsidian(async ({ app }, url) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            Object.assign(plugin.settings, { apiEndpoint: url, model: "mock-model", saveChatHistory: true });
            await plugin.saveSettings();
        }, llm.url);
        await browser.executeObsidianCommand("private-ai:open-local-llm-chat");
        await browser.$(`${view} textarea.local-llm-input`).waitForExist({ timeout: 10000 });
    });

    after(async function () {
        await llm?.close();
    });

    const lastAssistantText = (): Promise<string> =>
        browser.execute((sel) => {
            const all = document.querySelectorAll(`${sel} .local-llm-message-assistant .local-llm-message-content`);
            return (all[all.length - 1]?.textContent ?? "").trim();
        }, view);

    async function ask(text: string, expected: string): Promise<void> {
        await browser.$(`${view} textarea.local-llm-input`).setValue(text);
        await browser.$(`${view} .local-llm-send-button`).click();
        await browser.waitUntil(async () => (await lastAssistantText()).includes(expected), {
            timeout: 20000,
            timeoutMsg: `no reply containing "${expected}"`,
        }).catch(async (e) => {
            throw new Error(`${e.message}. Last reply: "${await lastAssistantText()}"`);
        });
    }

    it("saves a chat outside the plugin folder, not as a note", async function () {
        await ask(question, "Noted:");
        await browser.waitUntil(async () => llm.titleRequests.length === 1, { timeout: 5000, timeoutMsg: "no title was asked for" });
        expect(JSON.stringify(llm.titleRequests[0].messages)).toContain(question);
        const where = await browser.executeObsidian(async ({ app }) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            await new Promise((r) => setTimeout(r, 500));
            const chats = await plugin.chatHistory.list();
            return {
                titles: chats.map((c: any) => c.title),
                notesNamedLikeChats: app.vault.getMarkdownFiles().filter((f: any) => f.path.includes("chats/")).length,
                folderExists: await app.vault.adapter.exists(`${app.vault.configDir}/private-ai/chats`),
                inPluginFolder: await app.vault.adapter.exists(`${plugin.manifest.dir}/chats`),
            };
        });
        // The model's title, cleaned of quotes and the full stop.
        expect(where.titles).toContain(title);
        expect(where.folderExists).toBe(true);
        expect(where.inPluginFolder).toBe(false);
        expect(where.notesNamedLikeChats).toBe(0);
    });

    it("reopens the chat from History after New chat, and the agent remembers it", async function () {
        await browser.$(`${view} .local-llm-new-chat-button`).click();
        await browser.waitUntil(async () => (await browser.$$(`${view} .local-llm-message-user`).length) === 0, { timeout: 5000 });

        await browser.$(`${view} .local-llm-history-button`).click();
        // The saved chat's row, found by its short title.
        const openButton = async () =>
            (await browser.$$(`${view} .local-llm-history-item .local-llm-history-open`).filter(async (b) => (await b.getText()).includes(title)))[0];
        await browser.waitUntil(async () => !!(await openButton()), { timeout: 5000, timeoutMsg: "the saved chat is not in History" });
        await (await openButton()).click();

        await browser.waitUntil(
            async () => (await browser.execute((sel) => document.querySelector(`${sel} .local-llm-messages`)?.textContent ?? "", view)).includes(question),
            { timeout: 5000, timeoutMsg: "the saved messages were not shown" },
        );
        await ask("What did I ask before?", "You asked about history-eval-marker.");
    });

    it("keeps saved chats when the plugin folder is deleted and the plugin reinstalled", async function () {
        const titles = await browser.executeObsidian(async ({ app }) => {
            const plugins = (app as any).plugins;
            const dir: string = plugins.manifests["private-ai"].dir;
            const adapter = app.vault.adapter as any;
            // What an uninstall does (Obsidian deletes the plugin folder), then a reinstall of the same files.
            const files: Record<string, string> = {};
            for (const f of ["main.js", "manifest.json", "styles.css"]) files[f] = await adapter.read(`${dir}/${f}`);
            await plugins.disablePlugin("private-ai");
            await adapter.rmdir(dir, true);
            await adapter.mkdir(dir);
            for (const [f, text] of Object.entries(files)) await adapter.write(`${dir}/${f}`, text);
            await plugins.loadManifests();
            await plugins.enablePlugin("private-ai");
            const chats = await plugins.plugins["private-ai"].chatHistory.list();
            return chats.map((c: any) => c.title);
        });
        expect(titles).toContain(title);
    });

    it("lets the agent search and read saved chats with read-only tools", async function () {
        const out = await browser.executeObsidian(async ({ app }) => {
            const tools = (app as any).plugins.plugins["private-ai"].agentRuntime.tools as any[];
            const search = tools.find((t) => t.name === "search_chats");
            const read = tools.find((t) => t.name === "read_chat");
            const found: string = await search.run({ query: "history-eval-marker" });
            const id = /id (\S+):/.exec(found)?.[1] ?? "";
            return { found, readOnly: search.readOnly && read.readOnly, text: id ? await read.run({ id }) : "" };
        });
        expect(out.readOnly).toBe(true);
        expect(out.found).toContain("history-eval-marker");
        expect(out.text).toContain("Noted:");
    });
});
