import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

// The rules Obsidian's community plugin review runs. Run `npm run lint` from the project
// root so package.json and manifest.json are checked too. Like the review, this leaves out
// tests/ (unit tests and the real-Obsidian e2e suite run in Node, not in the plugin).
export default defineConfig([
	globalIgnores(["node_modules", "main.js", "demo-out", ".obsidian-cache", "tests", ".github"]),
	...obsidianmd.configs.recommended,
	{
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mjs", "esbuild.config.mjs", "scripts/*.mjs", "vitest.config.ts"],
				},
			},
		},
	},
	{
		// Developer scripts run in Node, not in Obsidian, so Node's fetch is the right tool there.
		files: ["scripts/**"],
		rules: { "no-restricted-globals": "off" },
	},
]);
