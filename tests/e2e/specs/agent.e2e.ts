import { browser, expect } from "@wdio/globals";
import { FakeLmStudio, lastUserText, startFakeLmStudio, toolResults } from "../support/fakeLmStudio";

/**
 * Offline agent evals in real Obsidian: the real plugin (Pi agent, built-in MCP
 * server, BM25 search) against a scripted OpenAI-compatible server.
 */
describe("Private Local AI agent in real Obsidian", function () {
    let llm: FakeLmStudio;

    before(async function () {
        llm = await startFakeLmStudio((body) => {
            const userText = lastUserText(body);
            // Each turn starts with the [Obsidian workspace] block; the question follows it.
            const question = userText.split("User question: ").pop() ?? userText;
            const results = toolResults(body);
            if (/summarize this note/i.test(question)) {
                if (results.length === 0) {
                    const active = userText.match(/Active note: (.+?)(?:\\n|\n)/)?.[1]?.trim() ?? "(none)";
                    return { toolCalls: [{ name: "read_note", args: { path: active } }] };
                }
                const firstHeading = results[0].match(/^# (.+)$/m)?.[1] ?? "nothing";
                return { text: `This note is about: ${firstHeading}.` };
            }
            if (/water heater/i.test(question)) {
                if (results.length === 0) return { toolCalls: [{ name: "search_notes", args: { query: "water heater replaced" } }] };
                if (results.length === 1) {
                    const path = results[0].match(/1\. (.+?\.md)/)?.[1] ?? "missing";
                    return { toolCalls: [{ name: "read_note", args: { path } }] };
                }
                const date = results[1].match(/replaced the water heater on (\d{4}-\d{2}-\d{2})/i)?.[1] ?? "unknown";
                return { text: `You replaced the water heater on ${date}.` };
            }
            if (/change tomatoes/i.test(question)) {
                if (results.length === 0) {
                    return { toolCalls: [{ name: "edit_note", args: { path: "Projects/Garden.md", old_text: "tomatoes", new_text: "peppers" } }] };
                }
                return { text: results[0].includes("declined") ? "OK, I did not edit it." : "Edited." };
            }
            if (/move the garden note/i.test(question)) {
                if (results.length === 0) {
                    return { toolCalls: [{ name: "move_note", args: { from: "Projects/Garden.md", to: "Archive/Garden.md" } }] };
                }
                return { text: results[0].includes("declined") ? "OK, I did not move it." : "Moved." };
            }
            if (/delete the garden note/i.test(question)) {
                if (results.length === 0) return { toolCalls: [{ name: "delete_note", args: { path: "Projects/Garden.md" } }] };
                return { text: results[0].includes("declined") ? "OK, I did not delete it." : "Deleted." };
            }
            if (/tidy the chores note/i.test(question)) {
                if (results.length === 0) {
                    return { toolCalls: [{ name: "edit_note", args: {
                        path: "Projects/Chores.md",
                        old_text: "# Chores\n- dishes\n- laundry\n- vacuum\n- trash",
                        new_text: "# Weekly chores\n- dishes\n- laundry\n- vacuum\n- recycling",
                    } }] };
                }
                return { text: results[0].includes("accepted only 1 of 2") ? "Applied the change you accepted." : results[0] };
            }
            if (/pantry note/i.test(question)) {
                if (results.length === 0) return { toolCalls: [{ name: "create_note", args: { path: "Projects/Pantry", content: "- rice" } }] };
                return { text: results[0].includes("Created") ? "Created the pantry note." : "I left your notes alone." };
            }
            if (/garden note/i.test(question)) {
                if (results.length === 0) return { toolCalls: [{ name: "create_note", args: { path: "Projects/Garden", content: "- plant tomatoes" } }] };
                return { text: "Created Projects/Garden.md." };
            }
            return { text: "Hello from the fake model." };
        });

        await browser.executeObsidian(async ({ app }, url) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            Object.assign(plugin.settings, { apiEndpoint: url, model: "mock-model", allowNoteChanges: true });
            await plugin.saveSettings();
        }, llm.url);
        await browser.executeObsidianCommand("private-ai:open-local-llm-chat");
        // On a slow CI machine the sidebar is still opening when the box exists; wait until it can be typed in.
        await browser.$('[data-type="local-llm-chat-view"] textarea.local-llm-input').waitForClickable({ timeout: 20000 });
    });

    after(async function () {
        await llm?.close();
    });

    async function ask(question: string): Promise<void> {
        const input = browser.$('[data-type="local-llm-chat-view"] textarea.local-llm-input');
        await input.waitForClickable({ timeout: 20000 });
        await input.setValue(question);
        await browser.$('[data-type="local-llm-chat-view"] .local-llm-send-button').click();
    }

    async function lastAssistantText(): Promise<string> {
        return browser.execute(() => {
            const all = document.querySelectorAll('[data-type="local-llm-chat-view"] .local-llm-message-assistant .local-llm-message-content');
            return (all[all.length - 1]?.textContent ?? "").trim();
        });
    }

    it("answers from the vault by searching and reading notes with tools", async function () {
        await ask("When did I replace the water heater?");
        await browser.waitUntil(async () => (await lastAssistantText()).includes("2024-03-15"), {
            timeout: 20000,
            timeoutMsg: "the agent never answered with the date from the note",
        }).catch(async (e) => {
            throw new Error(`${e.message}. Last reply: "${await lastAssistantText()}". Model requests: ${llm.requests.length}`);
        });
        // The model saw the BM25 hit and the note content, via MCP tools.
        const toolCallsSent = llm.requests.flatMap((r) => (r.messages ?? []).filter((m: any) => m.role === "assistant" && m.tool_calls));
        expect(toolCallsSent.length).toBeGreaterThanOrEqual(2);
        const agentRequest = llm.requests.find((r) => r.stream && r.tools);
        expect(agentRequest.tools.map((t: any) => t.function.name)).toContain("grep_notes");
        const sources = await browser.execute(() =>
            document.querySelector('[data-type="local-llm-chat-view"] .local-llm-sources')?.textContent ?? "");
        expect(sources).toContain("Sources");
        expect(sources).toContain("Water Heater");
        expect(sources).not.toContain("relevant");
    });

    async function answerConfirmation(button: "allow" | "deny"): Promise<string> {
        const dialog = browser.$('[data-testid="confirm-change"]');
        await dialog.waitForExist({ timeout: 20000 });
        const text = await dialog.getText();
        await browser.$(`[data-testid="confirm-change-${button}"]`).click();
        await dialog.waitForExist({ timeout: 5000, reverse: true });
        return text;
    }

    it("creates a note only after the user clicks Allow", async function () {
        await ask("Please make a garden note");
        const dialogText = await answerConfirmation("allow");
        expect(dialogText).toContain("Create Projects/Garden.md");
        expect(dialogText).toContain("- plant tomatoes");
        await browser.waitUntil(async () => (await lastAssistantText()).includes("Created Projects/Garden.md"), { timeout: 20000 });
        const content = await browser.executeObsidian(async ({ app }) => {
            const f = app.vault.getFileByPath("Projects/Garden.md");
            return f ? app.vault.read(f) : null;
        });
        expect(content).toBe("- plant tomatoes");
    });

    /** Every file and folder in the vault, with note contents, to prove a denied change left nothing behind. */
    async function vaultSnapshot(): Promise<Record<string, string>> {
        return browser.executeObsidian(async ({ app }) => {
            const snapshot: Record<string, string> = {};
            for (const entry of app.vault.getAllLoadedFiles()) {
                const file = app.vault.getFileByPath(entry.path);
                snapshot[entry.path] = file ? (file.extension === "md" ? await app.vault.read(file) : "(file)") : "(folder)";
            }
            return snapshot;
        });
    }

    // Each of these runs against the garden note created above, and must leave it exactly as it was.
    const deniedChanges = [
        {
            action: "edit",
            question: "Change tomatoes to peppers in the garden note",
            tool: "edit_note",
            dialog: ["Edit Projects/Garden.md", "tomatoes", "peppers"],
            reply: "did not edit",
        },
        {
            action: "move",
            question: "Move the garden note to the archive",
            tool: "move_note",
            dialog: ["Move Projects/Garden.md to Archive/Garden.md"],
            reply: "did not move",
        },
        {
            action: "delete",
            question: "Now delete the garden note",
            tool: "delete_note",
            dialog: ["Move Projects/Garden.md to the trash"],
            reply: "did not delete",
        },
    ];

    for (const change of deniedChanges) {
        it(`does not ${change.action} the note when the user clicks Deny`, async function () {
            const vaultBefore = await vaultSnapshot();
            expect(vaultBefore["Projects/Garden.md"]).toBe("- plant tomatoes");
            const requestsBefore = llm.requests.length;

            await ask(change.question);
            const dialogText = await answerConfirmation("deny");
            for (const expected of change.dialog) expect(dialogText).toContain(expected);
            // Wait for the turn to finish, so the tool has had every chance to run.
            await browser.waitUntil(async () => (await lastAssistantText()).includes(change.reply), {
                timeout: 20000,
                timeoutMsg: `the agent never reported that the ${change.action} was declined`,
            }).catch(async (e) => {
                throw new Error(`${e.message}. Last reply: "${await lastAssistantText()}"`);
            });

            // The model asked for exactly this tool, once, and was told the user said no.
            const turn = llm.requests.slice(requestsBefore);
            const lastRequest = turn[turn.length - 1];
            const messages: any[] = lastRequest.messages ?? [];
            const called = messages
                .slice(messages.map((m) => m.role).lastIndexOf("user") + 1)
                .filter((m) => m.role === "assistant" && m.tool_calls)
                .flatMap((m) => m.tool_calls.map((c: any) => c.function.name));
            expect(called).toEqual([change.tool]);
            const results = toolResults(lastRequest);
            expect(results.length).toBe(1);
            expect(results[0]).toContain("The user declined this change, so nothing was changed");

            expect(await vaultSnapshot()).toEqual(vaultBefore);
        });
    }

    describe("when changing notes is turned off (the default)", function () {
        const allowed = () => browser.executeObsidian(({ app }) => (app as any).plugins.plugins["private-ai"].settings.allowNoteChanges as boolean);
        const pantryExists = () => browser.executeObsidian(({ app }) => !!app.vault.getFileByPath("Projects/Pantry.md"));

        async function answerEnableQuestion(button: "yes" | "no"): Promise<string> {
            const dialog = browser.$('[data-testid="enable-changes"]');
            await dialog.waitForExist({ timeout: 20000 });
            const text = await browser.$(".modal").getText();
            await browser.$(`[data-testid="enable-changes-${button}"]`).click();
            await dialog.waitForExist({ timeout: 5000, reverse: true });
            return text;
        }

        before(async function () {
            await browser.executeObsidian(async ({ app }) => {
                const plugin = (app as any).plugins.plugins["private-ai"];
                plugin.settings.allowNoteChanges = false;
                await plugin.saveSettings();
            });
        });

        after(async function () {
            await browser.executeObsidian(async ({ app }) => {
                const plugin = (app as any).plugins.plugins["private-ai"];
                plugin.settings.allowNoteChanges = true;
                await plugin.saveSettings();
            });
        });

        it("asks whether to turn it on, and stays read-only when the user says No", async function () {
            await ask("Please make a pantry note");
            const question = await answerEnableQuestion("no");
            expect(question).toContain("change your notes?");
            expect(question).toContain("read-only");
            expect(question).toContain("Create note");
            await browser.waitUntil(async () => (await lastAssistantText()).includes("I left your notes alone"), { timeout: 20000 });
            // No change dialog followed, nothing was written, and the setting is still off.
            expect(await browser.$('[data-testid="confirm-change"]').isExisting()).toBe(false);
            expect(await pantryExists()).toBe(false);
            expect(await allowed()).toBe(false);
        });

        it("still searches and reads without asking", async function () {
            await ask("When did I replace the water heater?");
            await browser.waitUntil(async () => (await lastAssistantText()).includes("2024-03-15"), { timeout: 20000 });
            expect(await browser.$('[data-testid="enable-changes"]').isExisting()).toBe(false);
        });

        it("turns it on when the user says Yes, then asks to approve the change itself", async function () {
            await ask("Please make a pantry note");
            await answerEnableQuestion("yes");
            const dialogText = await answerConfirmation("allow");
            expect(dialogText).toContain("Create Projects/Pantry.md");
            await browser.waitUntil(async () => (await lastAssistantText()).includes("Created the pantry note"), { timeout: 20000 });
            expect(await pantryExists()).toBe(true);
            expect(await allowed()).toBe(true);
        });

        it("names the setting for what it allows", async function () {
            const main = await browser.getWindowHandle();
            await browser.executeObsidian(({ app }) => {
                (app as any).setting.open();
                (app as any).setting.openTabById("private-ai");
            });
            try {
                let names: string[] = [];
                await browser.waitUntil(async () => {
                    for (const handle of await browser.getWindowHandles()) {
                        await browser.switchToWindow(handle);
                        names = await browser.execute(() => Array.from(document.querySelectorAll(".setting-item-name")).map((n) => (n.textContent ?? "").trim()));
                        if (names.includes("Allow editing, deleting, and moving")) return true;
                    }
                    return false;
                }, { timeout: 10000, timeoutMsg: "the renamed setting was not found in the settings page" });
                expect(names).not.toContain("Allow note changes");
            } finally {
                if ((await browser.getWindowHandle()) !== main) await browser.execute(() => window.close());
                await browser.switchToWindow(main);
                await browser.executeObsidian(({ app }) => (app as any).setting.close());
            }
        });
    });

    it("keeps the vault tools inside Obsidian: no MCP sharing setting or network listener", async function () {
        const state = await browser.executeObsidian(({ app }) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            return {
                settingKeys: Object.keys(plugin.settings).filter((k) => /mcp/i.test(k)),
                runtimeKeys: Object.getOwnPropertyNames(Object.getPrototypeOf(plugin.agentRuntime)).filter((k) => /http|url|applyServer|listen/i.test(k)),
            };
        });
        expect(state.settingKeys).toEqual([]);
        expect(state.runtimeKeys).toEqual([]);
        await expect(fetch("http://127.0.0.1:22360/mcp", { method: "POST" })).rejects.toThrow();
    });

    it("shows an edit as a diff and applies only the changes the user accepts", async function () {
        await browser.executeObsidian(async ({ app }) => {
            const old = app.vault.getFileByPath("Projects/Chores.md");
            if (old) await app.vault.delete(old);
            await app.vault.create("Projects/Chores.md", "# Chores\n- dishes\n- laundry\n- vacuum\n- trash\n\nDone by Sunday.");
        });
        await ask("Please tidy the chores note");
        const dialog = browser.$('[data-testid="confirm-change"]');
        await dialog.waitForExist({ timeout: 20000 });
        const diff = await browser.$('[data-testid="confirm-change-diff"]').getText();
        // Both changes, the unchanged lines between them, and the context below.
        for (const expected of ["Chores", "Weekly chores", "laundry", "trash", "recycling", "Done by Sunday."]) expect(diff).toContain(expected);
        expect(await dialog.getText()).toContain("2 of 2 changes accepted");

        await browser.$('[data-testid="confirm-change-reject-2"]').click();
        expect(await browser.$('[data-testid="confirm-change-hunk-2"]').getAttribute("class")).toContain("is-rejected");
        const allow = browser.$('[data-testid="confirm-change-allow"]');
        expect(await allow.getText()).toBe("Allow 1 of 2");
        // Rejecting everything leaves nothing to allow.
        await browser.$('[data-testid="confirm-change-reject-all"]').click();
        expect(await allow.isEnabled()).toBe(false);
        await browser.$('[data-testid="confirm-change-accept-1"]').click();
        await allow.click();
        await dialog.waitForExist({ timeout: 5000, reverse: true });

        await browser.waitUntil(async () => (await lastAssistantText()).includes("Applied the change you accepted"), { timeout: 20000 })
            .catch(async (e) => { throw new Error(`${e.message}. Last reply: "${await lastAssistantText()}"`); });
        const content = await browser.executeObsidian(async ({ app }) => {
            const f = app.vault.getFileByPath("Projects/Chores.md");
            return f ? app.vault.read(f) : null;
        });
        expect(content).toBe("# Weekly chores\n- dishes\n- laundry\n- vacuum\n- trash\n\nDone by Sunday.");
    });

    it("keeps the exclusion text boxes inside their rows in settings", async function () {
        // Obsidian 1.15 opens settings in a window of its own.
        const main = await browser.getWindowHandle();
        await browser.executeObsidian(({ app }) => {
            (app as any).setting.open();
            (app as any).setting.openTabById("private-ai");
        });
        let settingsWindow = "";
        await browser.waitUntil(async () => {
            for (const h of await browser.getWindowHandles()) {
                if (h === main) continue;
                await browser.switchToWindow(h);
                if ((await browser.getTitle()).startsWith("Settings")) { settingsWindow = h; return true; }
            }
            return false;
        }, { timeout: 10000, timeoutMsg: "the settings window never opened" });
        try {
            const measure = async (width: number) => {
                const resized = await browser.execute((w) => {
                    try {
                        (window as any).require("@electron/remote").getCurrentWindow().setSize(w, 880);
                        return true;
                    } catch {
                        return false;
                    }
                }, width);
                // Generous waits: resizing and re-laying out the settings window is slow on CI machines.
                await browser.waitUntil(async () => !resized || (await browser.execute(() => window.innerWidth)) === width, { timeout: 15000, timeoutMsg: `the settings window never became ${width}px wide` });
                await browser.waitUntil(async () => (await browser.$$(".local-llm-exclusion-setting").length) === 2, { timeout: 15000, timeoutMsg: "the exclusion settings never appeared" });
                return browser.execute(() => Array.from(document.querySelectorAll(".local-llm-exclusion-setting")).map((row) => {
                    const r = row.getBoundingClientRect();
                    const t = row.querySelector("textarea")!.getBoundingClientRect();
                    return { vw: window.innerWidth, rowRight: Math.round(r.right), boxRight: Math.round(t.right), boxWidth: Math.round(t.width) };
                }));
            };
            // 1160 is the width where the old layout pushed the boxes out of their rows.
            for (const width of [1160, 700]) {
                const rows = await measure(width);
                expect(rows.length).toBe(2);
                for (const m of rows) {
                    expect(m.boxRight).toBeLessThanOrEqual(m.rowRight);
                    expect(m.boxWidth).toBeGreaterThan(150);
                }
            }
        } finally {
            await browser.execute(() => window.close());
            await browser.switchToWindow(main);
        }
    });

    it("reads the note the user has open when they ask about \"this note\"", async function () {
        // Open a note in the main area, then type in the chat pane (the chat has focus).
        await browser.executeObsidian(async ({ app }) => {
            const file = app.vault.getFileByPath("Home/Dishwasher Repair.md");
            if (!file) throw new Error("fixture note missing");
            await app.workspace.getLeaf("tab").openFile(file);
        });
        await browser.$('[data-type="local-llm-chat-view"] textarea.local-llm-input').click();
        const before = llm.requests.length;
        await ask("Summarize this note");
        await browser.waitUntil(async () => (await lastAssistantText()).includes("This note is about"), {
            timeout: 20000,
            timeoutMsg: "the agent never answered about the open note",
        }).catch(async (e) => {
            throw new Error(`${e.message}. Last reply: "${await lastAssistantText()}"`);
        });
        const first = llm.requests.slice(before).find((r) => r.stream && r.tools);
        const sent = lastUserText(first);
        expect(sent).toContain("[Obsidian workspace]");
        expect(sent).toContain("Active note: Home/Dishwasher Repair.md");
        expect(await lastAssistantText()).not.toContain("nothing");
        // No context picker or indexing status in the chat any more.
        const leftovers = await browser.execute(() => ({
            picker: !!document.querySelector('[data-type="local-llm-chat-view"] .local-llm-context-mode-container'),
            status: !!document.querySelector('[data-type="local-llm-chat-view"] .local-llm-rag-status-area'),
        }));
        expect(leftovers).toEqual({ picker: false, status: false });
    });

    it("deletes the old embedding index files from disk", async function () {
        const left = await browser.executeObsidian(async ({ app }) => {
            const plugin = (app as any).plugins.plugins["private-ai"];
            const adapter = app.vault.adapter;
            const dirs = [`${plugin.manifest.dir}/vector-index`, `${app.vault.configDir}/plugins/ObsidianPrivateAI/vector-index`];
            for (const dir of dirs) {
                if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
            }
            await adapter.write(`${dirs[0]}/embeddings.db`, "sqlite");
            await adapter.write(`${dirs[1]}/text-embeddings.json`, "[]");
            const result = await plugin.removeLegacyVectorStore();
            if (result.errors.length) throw new Error(result.errors.join("; "));
            const checks = [dirs[0], dirs[1], `${app.vault.configDir}/plugins/ObsidianPrivateAI`, plugin.manifest.dir];
            return Promise.all(checks.map((p) => adapter.exists(p)));
        });
        expect(left).toEqual([false, false, false, true]);
    });
});
