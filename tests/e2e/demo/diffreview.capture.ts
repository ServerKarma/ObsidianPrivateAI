import { browser } from "@wdio/globals";
import * as path from "node:path";
import { startFake, toolResults, question, type FakeServer } from "./fakeServer";
import * as k from "./kit";

/**
 * Click-through of the change review dialog: an edit shown as a before/after diff, one change
 * rejected, only the accepted ones applied; an append shown with the end of the note; and Deny
 * still leaving the note alone.
 * Run: DEMO=diffreview xvfb-run -a -s "-screen 0 1280x800x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts
 */
const OUT = path.resolve(__dirname, "..", "..", "..", "demo-out");
const NOTE = "Home/Weekend Chores.md";
const START = "# Chores\n\n- [ ] Clean gutters\n- [ ] Mow the lawn\n- [ ] Fix the porch light\n- [ ] Wash the car\n\nAsk the neighbors about the ladder.";

function reply(body: any) {
    const q = question(body);
    const results = toolResults(body);
    if (/tidy/i.test(q)) {
        if (results.length === 0) return { toolCalls: [{ name: "edit_note", args: {
            path: NOTE,
            old_text: "# Chores\n\n- [ ] Clean gutters\n- [ ] Mow the lawn\n- [ ] Fix the porch light\n- [ ] Wash the car",
            new_text: "# Weekend chores\n\n- [ ] Clean the gutters before the rain\n- [ ] Mow the lawn\n- [ ] Wash the car\n- [ ] Take the recycling out",
        } }] };
        const r = results[0];
        return { text: r.includes("accepted only") ? "Done. I applied the 3 changes you accepted and kept **Fix the porch light** on the list, as you asked." : r };
    }
    if (/reminder/i.test(q)) {
        if (results.length === 0) return { toolCalls: [{ name: "append_to_note", args: { path: NOTE, content: "\n## Reminders\n- Gutter guards are in the garage." } }] };
        return { text: "Added a reminders section at the end." };
    }
    if (/delete the car/i.test(q)) {
        if (results.length === 0) return { toolCalls: [{ name: "edit_note", args: { path: NOTE, old_text: "- [ ] Wash the car\n", new_text: "" } }] };
        return { text: results[0].includes("declined") ? "OK, I left the car on the list." : "Removed it." };
    }
    return { text: "Hello." };
}

describe("diffreview", function () {
    let llm: FakeServer;

    before(async function () {
        llm = await startFake(reply, { delayMs: 40 });
        await k.setupWindow();
        await k.setSettings({ apiEndpoint: llm.url, model: "mock-model", allowNoteChanges: true });
        await browser.executeObsidian(async ({ app }, [note, start]) => {
            for (const leaf of app.workspace.getLeavesOfType("markdown")) leaf.detach();
            const old = app.vault.getFileByPath(note);
            if (old) await app.vault.delete(old);
            await app.vault.create(note, start);
            await app.workspace.getLeaf(false).openFile(app.vault.getFileByPath(note)!);
        }, [NOTE, START]);
        await k.openChat();
    });

    after(async function () {
        await llm?.close();
    });

    it("records", async function () {
        const dialog = browser.$('[data-testid="confirm-change"]');
        const allow = browser.$('[data-testid="confirm-change-allow"]');
        await k.startRecording(OUT, "diff-review");
        await k.caption("Review the agent's edits as a diff before anything changes", 2600);

        await k.caption("Ask for a bigger edit", 0);
        await k.ask("Tidy up my weekend chores note", false);
        await dialog.waitForDisplayed({ timeout: 20000 });
        await k.caption("Each change shows before (red) and after (green), with the words that changed", 3200);
        await k.pointAt(browser.$('[data-testid="confirm-change-hunk-1"]'));
        await browser.pause(1500);

        await k.caption("Reject the change you don't want: here, keep \"Fix the porch light\"", 0);
        await k.click(browser.$('[data-testid="confirm-change-reject-3"]'), 2200);
        await k.pointAt(allow);
        await k.caption("Allow now applies only the accepted changes", 2200);
        await k.click(allow, 600);
        await k.turnOver();
        await k.caption("The note has 3 of the 4 changes; the porch light stayed", 3400);

        await k.caption("Appending shows the end of the note and the new text", 0);
        await k.ask("Add a reminder about the gutter guards", false);
        await dialog.waitForDisplayed({ timeout: 20000 });
        await browser.pause(2600);
        await k.click(allow, 600);
        await k.turnOver();
        await browser.pause(2000);

        await k.caption("A one-line change is simply Allow or Deny, and Deny still changes nothing", 0);
        await k.ask("Delete the car from the list", false);
        await dialog.waitForDisplayed({ timeout: 20000 });
        await browser.pause(2200);
        await k.click(browser.$('[data-testid="confirm-change-deny"]'), 600);
        await k.turnOver();
        await browser.pause(2500);

        const content = await browser.executeObsidian(async ({ app }, note) => app.vault.read(app.vault.getFileByPath(note)!), NOTE);
        if (!content.includes("Fix the porch light") || !content.includes("Wash the car") || content.includes("Take the recycling") === false) {
            throw new Error(`unexpected note: ${content}`);
        }
        await k.stopRecording();
    });
});
