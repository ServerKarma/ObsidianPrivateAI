import * as path from "path";
import { fileURLToPath } from "url";
import { config as base } from "./wdio.conf.mts";

const e2eDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Runs one prompt against a real local server on a copy of a real vault, and records where
 * Obsidian's window stopped responding (see live/freeze.profile.ts):
 *   PROFILE_VAULT=<copy of a vault, without .obsidian/plugins> PROFILE_PROMPT="..." npx wdio run tests/e2e/wdio.profile.conf.mts
 * Everything stays on this computer.
 */
const capability = (base.capabilities as WebdriverIO.Capabilities[])[0];
export const config: WebdriverIO.Config = {
    ...base,
    specs: [path.join(e2eDir, "live", "freeze.profile.ts")],
    capabilities: [{
        ...capability,
        "wdio:obsidianOptions": {
            ...capability["wdio:obsidianOptions"],
            vault: process.env.PROFILE_VAULT ?? path.join(e2eDir, "vault"),
        },
    }],
    mochaOpts: { ui: "bdd", timeout: 40 * 60 * 1000 },
};
