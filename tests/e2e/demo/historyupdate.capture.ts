import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const OLD_QUESTION = "Which plants need repotting this spring?";
const NEW_QUESTION = "When did I replace the water heater?";

function reply(body: any) {
    const q = question(body);
    if (/repotting/i.test(q) && /earlier|before|you said/i.test(q)) {
        const results = toolResults(body);
        if (results.length === 0) return { toolCalls: [{ name: "search_chats", args: { query: "plants repotting" } }] };
        if (results.length === 1) return { toolCalls: [{ name: "read_chat", args: { id: /id (\S+):/.exec(results[0])?.[1] ?? "" } }] };
        return { text: results[1].includes("fiddle leaf fig")
            ? "In your chat on Dec 7 I said the **fiddle leaf fig** and the **snake plant** are root-bound and need repotting."
            : "I couldn't find that chat." };
    }
    if (/what did I ask/i.test(q)) {
        const all = JSON.stringify(body.messages ?? []);
        return { text: all.includes("water heater") ? "You asked when you replaced the **water heater**." : "I don't know." };
    }
    if (/water heater/i.test(q)) return { text: "You replaced the water heater on **March 15, 2024**." };
    return { text: "Noted." };
}

/** What an update or reinstall does: the plugin is turned off, its folder replaced, and it is turned back on. */
async function reinstall(wipeFolder: boolean): Promise<void> {
    await browser.executeObsidian(async ({ app }, wipe) => {
        const plugins = (app as any).plugins;
        const dir: string = plugins.manifests["private-ai"].dir;
        const adapter = app.vault.adapter as any;
        const files: Record<string, string> = {};
        for (const f of ["main.js", "manifest.json", "styles.css"]) files[f] = await adapter.read(`${dir}/${f}`);
        await plugins.disablePlugin("private-ai");
        if (wipe) {
            await adapter.rmdir(dir, true);
            await adapter.mkdir(dir);
        }
        for (const [f, text] of Object.entries(files)) await adapter.write(`${dir}/${f}`, text);
        await plugins.loadManifests();
        await plugins.enablePlugin("private-ai");
    }, wipeFolder);
    await browser.pause(800);
}

async function showHistory(): Promise<void> {
    await k.click(browser.$(`${k.CHAT} .local-llm-history-button`), 2200);
}

const historyRow = (text: string) =>
    browser.$$(`${k.CHAT} .local-llm-history-item .local-llm-history-open`).filter(async (b) => (await b.getText()).includes(text));

describe("historyupdate", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 600 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", saveChatHistory: true });
        // A chat that the previous release saved inside the plugin folder.
        await browser.executeObsidian(async ({ app }, q) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            await plugin.chatHistory.clear();
            const adapter = app.vault.adapter as any;
            const dir = `${plugin.manifest.dir}/chats`;
            if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
            const at = "2026-12-07T18:00:00.000Z";
            await adapter.write(`${dir}/20261207T180000Z-old001.json`, JSON.stringify({
                version: 1, id: "20261207T180000Z-old001", title: q, createdAt: at, updatedAt: at,
                messages: [
                    { id: "u1", role: "user", content: q, timestamp: at },
                    { id: "a1", role: "assistant", content: "The **fiddle leaf fig** and the **snake plant** are root-bound.", timestamp: at },
                ],
                agentMessages: [],
            }));
        }, OLD_QUESTION);
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        await k.startRecording(OUT, "historyupdate");
        await k.caption("A chat saved by the previous release sits in the plugin folder", 2200);
        await k.caption("Updating Private Local AI to this version…", 0);
        await reinstall(false);
        await k.openChat();

        await k.caption("After the update, History still lists that chat (moved out of the plugin folder)", 0);
        await showHistory();
        if ((await historyRow(OLD_QUESTION).length) === 0) throw new Error("old chat not migrated");
        await k.click((await historyRow(OLD_QUESTION))[0], 2200);

        await k.caption("New chat, ask a question: it is saved too", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-new-chat-button`), 800);
        await k.ask(NEW_QUESTION);
        if (!/March 15, 2024/.test(await k.lastAnswer())) throw new Error("answer missing");

        await k.caption("Uninstalling and reinstalling the plugin: Obsidian deletes its whole folder", 0);
        await reinstall(true);
        // An uninstall also deletes data.json, so point the fresh install at the stand-in server again.
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", saveChatHistory: true });
        await k.openChat();

        await k.caption("Both chats are still in History", 0);
        await showHistory();
        if ((await historyRow(NEW_QUESTION).length) === 0 || (await historyRow(OLD_QUESTION).length) === 0) throw new Error("chats lost on reinstall");

        await k.caption("Reopen one and keep going: the agent still has the conversation", 0);
        await k.click((await historyRow(NEW_QUESTION))[0], 1200);
        await k.ask("What did I ask before?");
        const got = await k.lastAnswer(); if (!/water heater/.test(got)) throw new Error("context lost: " + got + " :: " + JSON.stringify(llm.requests?.slice?.(-1) ?? "").slice(0, 3000));
        await browser.pause(1200);

        await k.caption("New: the agent can search past chats when a question needs it", 0);
        await k.click(browser.$(`${k.CHAT} .local-llm-new-chat-button`), 800);
        await k.ask("Which plants did you say needed repotting earlier?");
        if (!/fiddle leaf fig/.test(await k.lastAnswer())) throw new Error("chat search failed");
        await browser.pause(2500);

        await k.caption("Settings say where chats are kept", 0);
        await k.openPluginSettings();
        const save = await k.settingControl("Save chats", ".checkbox-container");
        await save.scrollIntoView({ block: "center" });
        await k.pointAt(save);
        await browser.pause(3500);
        await k.closeSettings();
        await k.stopRecording();
    });
});
