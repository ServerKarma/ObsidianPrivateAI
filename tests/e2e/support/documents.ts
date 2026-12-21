import { browser } from "@wdio/globals";
import * as fs from "node:fs";
import * as path from "node:path";

const FIXTURES = path.resolve(__dirname, "..", "fixtures", "documents");

/** The fixture PDF and canvas, and where they go in the test vault. */
export const DOCUMENTS = {
    pdf: { from: "Heat Pump Manual.pdf", to: "Manuals/Heat Pump Manual.pdf" },
    canvas: { from: "Kitchen Remodel.canvas", to: "Plans/Kitchen Remodel.canvas" },
};

/** Copies the fixture PDF and canvas into the vault (they aren't in tests/e2e/vault, so other evals don't see them). */
export async function addDocuments(): Promise<void> {
    const files = Object.values(DOCUMENTS).map((d) => ({ to: d.to, base64: fs.readFileSync(path.join(FIXTURES, d.from)).toString("base64") }));
    await browser.executeObsidian(async ({ app }, list) => {
        for (const f of list) {
            const folder = f.to.split("/").slice(0, -1).join("/");
            if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
            const existing = app.vault.getFileByPath(f.to);
            if (existing) await app.vault.delete(existing);
            const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
            await app.vault.createBinary(f.to, bytes.buffer);
        }
    }, files);
}

/** Removes what addDocuments added. */
export async function removeDocuments(): Promise<void> {
    await browser.executeObsidian(async ({ app }, paths) => {
        for (const p of paths) {
            const file = app.vault.getAbstractFileByPath(p);
            if (file) await app.vault.delete(file, true);
        }
        for (const folder of ["Manuals", "Plans"]) {
            const f = app.vault.getFolderByPath(folder);
            if (f && f.children.length === 0) await app.vault.delete(f, true);
        }
    }, Object.values(DOCUMENTS).map((d) => d.to));
}
