import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, toolResults, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const REMOTE = "https://llm.example.com/v1/chat/completions";

function reply(body: any) {
    const q = question(body);
    if (/water heater/i.test(q)) {
        if (toolResults(body).length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "water heater replaced" } }] };
        return { text: "You replaced the water heater on **2024-03-15**." };
    }
    return { text: "Your sourdough recipe uses **75% hydration**." };
}

const notice = () => browser.$(`${k.CHAT} .local-llm-remote-server-notice`);
const settingsWarning = () => browser.$(".local-llm-remote-server-warning");

async function setEndpoint(value: string): Promise<void> {
    const field = await k.settingControl("API endpoint", "input");
    await k.pointAt(field);
    await field.click();
    await browser.keys(["Control", "a"]);
    await browser.keys("Backspace");
    await k.typeInto(field, value);
    await browser.pause(800);
}

describe("Remote server warning demo", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 60 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model" });
        await k.openChat();
        await k.startRecording(OUT, "remote-server-warning");
    });

    after(async function () {
        await k.stopRecording();
        await llm?.close();
    });

    it("records", async function () {
        await k.caption("The server runs on this computer, so there is no warning and the chat works as usual", 2600);
        await k.ask("When did I replace the water heater?");
        if (await notice().isDisplayed()) throw new Error("warning shown for a local server");

        await k.caption("Point the API endpoint at a server on the internet");
        await k.openPluginSettings();
        await setEndpoint(REMOTE);
        await k.pointAt(settingsWarning());
        await k.caption("Settings warns right away: questions and the notes the AI reads would leave your network", 3200);
        if (!(await settingsWarning().isDisplayed())) throw new Error("no warning in settings");
        await k.closeSettings();

        await k.caption("The chat shows the same warning at the top while that server is set", 2800);
        await k.pointAt(notice());
        await browser.pause(1500);
        if (!(await notice().isDisplayed())) throw new Error("no warning in the chat");

        await k.caption("Back to the server on this computer: the warning goes away");
        await k.openPluginSettings();
        await setEndpoint(llm.url);
        if (await settingsWarning().isDisplayed()) throw new Error("warning stayed in settings");
        await browser.pause(1000);
        await k.closeSettings();
        await browser.pause(800);
        if (await notice().isDisplayed()) throw new Error("warning stayed in the chat");

        await k.caption("And chatting still works");
        await k.ask("What hydration is my sourdough?");
        if (!/75%/.test(await k.lastAnswer())) throw new Error("chat did not answer");
        await k.caption("Done: a clear warning in settings and the chat for servers outside your network", 2600);
    });
});
