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
    before: async () => {
        if (process.env.SETUP_WIZARD) return;
        const { browser } = await import("@wdio/globals");
        await browser.executeObsidian(async ({ app }) => {
            const plugin = (app as any).plugins?.plugins?.["private-ai"];
            if (!plugin) return;
            plugin.closeSetupWizard?.();
            if (plugin.settings && !plugin.settings.setupWizardShown) {
                plugin.settings.setupWizardShown = true;
                await plugin.saveSettings();
            }
        });
    },
};
