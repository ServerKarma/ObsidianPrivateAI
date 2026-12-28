import { browser, expect } from "@wdio/globals";
import { type FakeLmStudio, lastUserText, startFakeLmStudio, toolResults } from "../support/fakeLmStudio";

const CHAT = '[data-type="local-llm-chat-view"]';
const HEATER = "Home/Water Heater Replacement.md";
const DISHWASHER = "Home/Dishwasher Repair.md";

/** True for a request from a research agent rather than the chat agent. */
const isResearcher = (body: any) => JSON.stringify(body.messages?.[0]?.content ?? "").includes("You are a research agent");

describe("research agents in real Obsidian", function () {
    let llm: FakeLmStudio;

    before(async function () {
        llm = await startFakeLmStudio((body) => {
            const results = toolResults(body);
            if (isResearcher(body)) {
                const heater = /water heater/i.test(lastUserText(body));
                if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: heater ? "water heater" : "dishwasher" } }] };
                if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: heater ? HEATER : DISHWASHER } }] };
                return { text: `- ${heater ? HEATER : DISHWASHER}: dated ${results[1].match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "unknown"}` };
            }
            if (results.length === 0) return { toolCalls: [{ name: "research_vault", args: { questions: ["When was the water heater replaced?", "When was the dishwasher repaired?"] } }] };
            return { text: `Both are done. Reports: ${(results[0].match(/^## Report/gm) ?? []).length}.` };
        });
        await browser.executeObsidian(async ({ app }, url) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            Object.assign(plugin.settings, { apiEndpoint: url, model: "mock-model" });
            await plugin.saveSettings();
        }, llm.url);
        await browser.executeObsidianCommand("private-ai:open-local-llm-chat");
        await browser.$(`${CHAT} textarea.local-llm-input`).waitForClickable({ timeout: 20000 });
    });

    after(async function () {
        await llm?.close();
    });

    it("answers from their reports, without the notes in the chat's own requests", async function () {
        await browser.$(`${CHAT} textarea.local-llm-input`).setValue("What was fixed at home?");
        await browser.$(`${CHAT} .local-llm-send-button`).click();
        await browser.waitUntil(async () => browser.execute((chat) =>
            (document.querySelector(`${chat} .local-llm-message-assistant`)?.textContent ?? "").includes("Reports: 2."), CHAT),
        { timeout: 20000, timeoutMsg: "no answer from the reports" });

        const researchers = llm.requests.filter(isResearcher);
        expect(researchers).toHaveLength(6);
        expect(researchers.every((r) => r.tools.every((t: any) => !/create|edit|append|move|delete|research/.test(t.function.name)))).toBe(true);
        // The text of a note reaches its research agent, and never the chat agent.
        const noteText = await browser.executeObsidian(async ({ app }, p) => {
            const lines = (await app.vault.read(app.vault.getFileByPath(p)!)).split("\n");
            return lines.sort((a, b) => b.length - a.length)[0].slice(0, 60);
        }, HEATER);
        const sent = (bodies: any[]) => bodies.flatMap((b) => b.messages.map((m: any) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))).join("\n");
        expect(sent(researchers)).toContain(noteText);
        expect(sent(llm.requests.filter((r) => !isResearcher(r)))).not.toContain(noteText);

        // The notes the reports came from are the answer's sources.
        const sources = await browser.execute((chat) => document.querySelector(`${chat} .local-llm-sources`)?.textContent ?? "", CHAT);
        expect(sources).toContain("Water Heater Replacement");
        expect(sources).toContain("Dishwasher Repair");
        await browser.$(`${CHAT} .local-llm-thinking-toggle`).click();
        const thinking = await browser.execute((chat) => document.querySelector(`${chat} .local-llm-thinking-container`)?.textContent ?? "", CHAT);
        expect(thinking).toContain("Sending out 2 research agents");
        expect(thinking).toContain("Agent 2 is back: read 1 note");
    });
});
