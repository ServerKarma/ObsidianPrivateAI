import { browser, expect } from "@wdio/globals";
import { addDocuments, DOCUMENTS, removeDocuments } from "../support/documents";

/**
 * PDFs and canvases in real Obsidian: PDF text comes from Obsidian's own PDF.js, canvases from their
 * cards. Both must be found by search_notes and grep_notes and read by read_note.
 */
describe("Private Local AI reads PDFs and canvases", function () {
    async function runTool(name: string, args: Record<string, unknown>): Promise<string> {
        return browser.executeObsidian(async ({ app }, toolName, toolArgs) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            const tool = plugin.agentRuntime.tools.find((t: any) => t.name === toolName);
            return String(await tool.run(toolArgs));
        }, name, args);
    }

    before(async function () {
        await addDocuments();
    });

    after(async function () {
        await removeDocuments();
    });

    it("reads a PDF's pages on the device with Obsidian's PDF reader", async function () {
        const text = await runTool("read_note", { path: DOCUMENTS.pdf.to });
        expect(text).toMatch(/PDF: text read from its pages/);
        expect(text).toContain("[Page 3]");
        expect(text).toContain("E4: low refrigerant pressure");
    });

    it("finds the PDF and the canvas with search_notes", async function () {
        expect(await runTool("search_notes", { query: "error code E4 refrigerant" })).toMatch(/^1\. Manuals\/Heat Pump Manual\.pdf \[PDF/);
        expect(await runTool("search_notes", { query: "order cabinets kitchen" })).toMatch(/^1\. Plans\/Kitchen Remodel\.canvas \[canvas/);
    });

    it("greps their text, not their raw bytes or JSON", async function () {
        expect(await runTool("grep_notes", { pattern: "20x25x4" })).toContain("Manuals/Heat Pump Manual.pdf:");
        expect(await runTool("grep_notes", { pattern: "Rivera Builders" })).toContain("Plans/Kitchen Remodel.canvas:");
        expect(await runTool("grep_notes", { pattern: "\"fromNode\"" })).toBe("No matches.");
    });

    it("reads a canvas as its cards and won't edit it", async function () {
        const text = await runTool("read_note", { path: "Kitchen Remodel" });
        expect(text).toContain("Order the cabinets by **March 3**");
        expect(text).toContain("Card showing Home/Paint Colors.md");
        expect(text).not.toContain("\"nodes\"");
        const edit = await browser.executeObsidian(async ({ app }, p) => {
            const tool = (app as any).plugins.plugins["private-ai"].agentRuntime.tools.find((t: any) => t.name === "edit_note");
            try {
                await tool.run({ path: p, old_text: "March 3", new_text: "March 4" });
                return "edited";
            } catch (e) {
                return String((e as Error).message);
            }
        }, DOCUMENTS.canvas.to);
        expect(edit).toMatch(/can't be edited/);
    });
});
