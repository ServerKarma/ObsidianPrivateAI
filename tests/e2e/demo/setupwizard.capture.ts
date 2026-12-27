import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import * as k from "./kit";

/**
 * The first-run setup wizard. Run with SETUP_WIZARD=1 so the wizard that opens on a
 * fresh install stays open:
 *   SETUP_WIZARD=1 DEMO=setupwizard xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 * The scripted servers listen on LM Studio's and Ollama's usual ports (1234, 11434).
 */
const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const NOTE = "Home/Water Heater Replacement.md";
const GB = 1024 ** 3;

function reply(body: any) {
    if (!body.stream) {
        return /say hello/i.test(question(body))
            ? { text: "Hello! I'm ready to help you search, read and organize your notes." }
            : { text: "Water heater replacement date" };
    }
    const results = toolResults(body);
    if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "water heater replaced" } }] };
    if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: NOTE } }] };
    return { text: "You replaced the water heater on **March 15, 2024** (from *Water Heater Replacement*)." };
}

const wizard = () => browser.$(".local-llm-setup-modal");
const button = (label: string) => browser.$(`//div[contains(@class,'local-llm-setup-modal')]//button[normalize-space()='${label}']`);
const heading = () => browser.$(".local-llm-setup-heading").getText();

async function waitHeading(pattern: RegExp, timeout = 20000): Promise<void> {
    await browser.waitUntil(async () => pattern.test(await heading()), { timeout, timeoutMsg: `wizard heading never matched ${pattern}` });
}

describe("setup wizard", function () {
    const servers: FakeServer[] = [];

    before(async function () {
        await k.setupWindow();
    });

    after(async function () {
        for (const s of servers) await s.close();
    });

    it("records", async function () {
        await k.startRecording(OUT, "setupwizard");
        await wizard().waitForDisplayed({ timeout: 20000 });
        await k.caption("On first start, the setup wizard looks for a local AI server on this computer", 0);
        await waitHeading(/No local AI server/);
        await browser.pause(4000);

        await k.caption("Nothing running yet. Start LM Studio and Ollama, then click Search again", 0);
        servers.push(await startFake(reply, { port: 1234, delayMs: 40 }));
        servers.push(await startFake(reply, {
            kind: "ollama", port: 11434, delayMs: 40, ollamaModels: [
                { name: "gemma4:e4b", size: 9.6 * GB, capabilities: ["completion", "tools", "vision"] },
                { name: "llama2:7b", size: 3.8 * GB, capabilities: ["completion"] },
            ],
        }));
        await browser.pause(1500);
        await k.click(button("Search again"), 600);
        await waitHeading(/Found 2 local AI servers/);
        await k.caption("Both are found. Pick Ollama", 1200);
        await k.click(browser.$("//div[contains(concat(' ',@class,' '),' local-llm-setup-server ')][.//span[normalize-space()='Ollama']]"), 1500);
        await k.click(button("Next"), 800);

        await waitHeading(/Choose a model in Ollama/);
        await k.caption("It suggests a model that suits this computer's memory (★)", 3500);
        const select = browser.$(".local-llm-setup-model select:not(.is-measuring)");
        await k.caption("A model that can't use tools gets a warning", 0);
        await k.pointAt(select);
        await select.selectByIndex(1);
        await browser.execute((el: any) => el.dispatchEvent(new Event("change")), await select as any);
        await browser.pause(3000);
        await k.caption("Back to the suggested model, then Next", 0);
        await select.selectByIndex(0);
        await browser.execute((el: any) => el.dispatchEvent(new Event("change")), await select as any);
        await browser.pause(1500);
        await k.click(button("Next"), 300);

        await k.caption("It asks the model a test question", 0);
        await waitHeading(/It works/);
        await browser.pause(3500);
        await k.caption("Finish saves Ollama and gemma4:e4b, and opens the chat", 0);
        await k.click(button("Finish and open chat"), 1500);
        const saved = await browser.executeObsidian(({ app }) => {
            const s = (app as any).plugins.plugins["private-ai"].settings;
            return `${s.serverType} ${s.apiEndpoint} ${s.model}`;
        });
        if (saved !== "ollama http://localhost:11434/v1/chat/completions gemma4:e4b") throw new Error("saved: " + saved);

        await k.openChat();
        await k.caption("The chat now answers with the chosen model", 0);
        await k.ask("When did I replace the water heater?");
        const answer = await k.lastAnswer();
        if (!/March 15, 2024/.test(answer)) throw new Error("answer: " + answer);
        const ollamaChats = servers[1].requests.filter((r) => r.stream && r.model === "gemma4:e4b");
        if (ollamaChats.length === 0) throw new Error("the chat did not go to Ollama");
        await browser.pause(2500);

        await k.caption("Run it again any time from the plugin's options", 0);
        await k.openPluginSettings();
        const run = await k.settingControl("Setup wizard", "button");
        await k.pointAt(run);
        await browser.pause(2500);
        await k.closeSettings();
        await k.caption("…or from the command palette", 0);
        await browser.executeObsidianCommand("command-palette:open");
        await browser.pause(600);
        await browser.keys("set up local server".split(""));
        await browser.pause(2000);
        await browser.keys(["Enter"]);
        await wizard().waitForDisplayed({ timeout: 10000 });
        await waitHeading(/Found 2 local AI servers/);
        await browser.pause(3000);
        await k.stopRecording();
    });
});
