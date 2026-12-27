import { browser } from "@wdio/globals";
import * as path from "node:path";
import { question, startFake, toolResults, type FakeServer } from "./fakeServer";
import { addDocuments, DOCUMENTS, removeDocuments } from "../support/documents";
import * as k from "./kit";

const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const NOTE = "Home/Furnace Filter Schedule.md";

/** The line of a tool result that holds `needle`, so the scripted answer only says what the plugin really read. */
function lineWith(results: string[], needle: string): string {
    const line = results.slice(-1).join("\n").split("\n").find((l) => l.includes(needle));
    if (!line) throw new Error(`the tool results did not contain "${needle}"`);
    return line.replace(/^\s*\d+\.\s*/, "").replace(/\*\*/g, "").trim();
}

function reply(body: any) {
    const q = question(body).toLowerCase();
    const results = toolResults(body);
    if (q.includes("e4")) {
        if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "heat pump error E4" } }] };
        if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: DOCUMENTS.pdf.to } }] };
        return { text: `Your heat pump manual (page 3) says: **${lineWith(results, "E4:")}**` };
    }
    if (q.includes("cabinets")) {
        if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "order kitchen cabinets" } }] };
        if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: DOCUMENTS.canvas.to } }] };
        return { text: `Your kitchen remodel canvas says: **${lineWith(results, "March 3")}**. Demolition starts April 14.` };
    }
    if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "furnace filter size" } }] };
    if (results.length === 1) return { toolCalls: [{ name: "read_note", args: { path: NOTE } }] };
    return { text: `Your furnace takes a **${lineWith(results, "Size:").replace(/^- Size:\s*/, "")}** filter, swapped every 90 days.` };
}

async function openFile(p: string): Promise<void> {
    await browser.executeObsidian(async ({ app }, file) => {
        await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(file)!);
    }, p);
}

describe("documents", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 50 });
        await addDocuments();
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", contextNotesVisible: true });
    });

    after(async function () {
        await llm?.close();
        await removeDocuments();
    });

    it("records", async function () {
        await k.openChat();
        await openFile(DOCUMENTS.pdf.to);
        await browser.pause(1500);
        await k.startRecording(OUT, "documents");
        await k.caption("A PDF manual in the vault", 2500);

        await k.caption("Ask about it: the agent searches the PDF's text", 0);
        await k.ask("What does error E4 on the heat pump mean?");
        await browser.pause(2500);

        await k.caption("The answer lists the PDF it read; click it to open", 0);
        await k.click(browser.$$(`${k.CHAT} .local-llm-used-note-item`)[0], 2500);

        await openFile(DOCUMENTS.canvas.to);
        await k.caption("Canvases work too: the agent reads the words on their cards", 2500);
        await k.ask("When do the kitchen cabinets need to be ordered?");
        await browser.pause(3000);

        await k.caption("Questions about ordinary notes work as before", 0);
        await k.ask("What size is the furnace filter?");
        await browser.pause(3000);
        await k.stopRecording();
    });
});
