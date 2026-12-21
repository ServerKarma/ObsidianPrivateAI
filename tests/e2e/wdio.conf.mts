import * as path from "path";
import { fileURLToPath } from "url";

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(e2eDir, "..", "..");

export const config: WebdriverIO.Config = {
    runner: "local",
    framework: "mocha",
    specs: ["./specs/**/*.e2e.ts"],
    maxInstances: 1,

    capabilities: [
        {
            browserName: "obsidian",
            browserVersion: "latest",
            "wdio:obsidianOptions": {
                installerVersion: "latest",
                plugins: [rootDir],
                vault: path.join(e2eDir, "vault"),
            },
        },
    ],

    services: ["obsidian"],
    reporters: ["obsidian"],
    cacheDir: path.join(rootDir, ".obsidian-cache"),
    mochaOpts: {
        ui: "bdd",
        timeout: 120000,
    },
    logLevel: "warn",

    // Every run starts as a fresh install, which opens the setup wizard. Specs that
    // aren't about the wizard start with it closed (SETUP_WIZARD=1 leaves it open).
    beforeSuite: async () => {
        if (process.env.SETUP_WIZARD) return;
        const { browser } = await import("@wdio/globals");
        await browser.waitUntil(async () => {
            try {
                return await browser.executeObsidian(async ({ app }) => {
                    const plugin = (app as any).plugins?.plugins?.["private-ai"];
                    if (!plugin?.settings) return false;
                    plugin.closeSetupWizard?.();
                    if (!plugin.settings.setupWizardShown) {
                        plugin.settings.setupWizardShown = true;
                        await plugin.saveSettings();
                    }
                    return true;
                });
            } catch {
                return false;
            }
        }, { timeout: 30000, interval: 500, timeoutMsg: "Private Local AI did not load" });
    },
};
