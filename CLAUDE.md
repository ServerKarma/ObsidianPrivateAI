# Private Local AI: notes for Claude

Private Local AI is an Obsidian plugin (desktop only) that chats with your notes through a local AI server (LM Studio, Ollama, llama.cpp or Jan). See `README.md` for what it does and how it works.

## Rules

- **Nothing leaves the device.** No telemetry, no network calls except to the local AI server the user configured, and no dependency that phones home. Check new packages for this before adding them.
- **The vault is never exposed outside the plugin.** The MCP server in `src/agent/mcp/` runs in-process for the chat agent only. Don't add a network listener or share it with other apps.
- **Vault changes need the user's confirmation.** The create, edit, move and delete note tools must go through the confirmation modal (`src/agent/obsidian/ConfirmChangeModal.ts`) before touching anything.
- **No model-parameter settings.** Context window, max tokens and temperature come from the model loaded in the local server. Don't add sliders for them.
- **Retrieval is BM25 + grep** (`src/agent/search/`). No embeddings or vector store.

## Layout

- `src/agent/` is the agent stack: Pi harness (`pi/`), built-in MCP server (`mcp/`), vault tools (`tools/`), search (`search/`) and the `VaultPort` abstraction (`vault/`). Only `src/agent/obsidian/` may import `obsidian` or touch the DOM; `tests/agent/purity.test.ts` enforces this.
- `src/views/` holds the chat view and modals, `src/services/` the LLM client, chat history and prompt templates, `src/main.ts` the plugin and settings tab.
- `tests/` has the Vitest suites (`obsidian` is mocked by `tests/mocks/obsidian.ts`). `tests/e2e/` runs real Obsidian via wdio-obsidian-service against `tests/e2e/vault/`.

## Working on it

- Run `npm run build` (type check + bundle) after every change, and `npm test` before you finish.
- **Before opening or updating any pull request, `npm run check:review` must pass.** It mirrors Obsidian's community plugin review: `npm run lint` (the review's eslint rules plus its CSS rule, no `!important` in `styles.css`) and `npm audit` (the review's dependency advisories). Errors in that review get the plugin delisted, so don't open a PR with it failing, and fix new warnings rather than adding to them. CI runs the same check on every PR. `npm run eval:offline` runs the real-Obsidian suite with a scripted model.
- Releases are automatic: every push to `main` runs `.github/workflows/auto-release.yml`, which bumps the patch version, builds, tests, tags and publishes. Don't bump versions by hand.
- Pull requests should include a short GIF or video of the change working in the real plugin UI, or say that the change has no visible UI effect.

## Code conventions

- TypeScript. Avoid `any` unless there is no reasonable alternative. Prefer `const`/`let` and `async`/`await`.
- Log through `LoggingUtility` (`src/utils/LoggingUtility.ts`), not `console`. Only errors show by default.
- Follow Obsidian's plugin guidelines:
  - Use `this.app`, never the global `app`.
  - Build DOM with `createEl`/`createDiv`/`createSpan` and clear it with `el.empty()`. Never use `innerHTML`, `outerHTML` or `insertAdjacentHTML`.
  - Style with CSS classes in `styles.css` and Obsidian's CSS variables, not inline `el.style`.
  - Register events, intervals and commands with `registerEvent`, `registerInterval` and `addCommand` so they clean up on unload. Don't detach leaves in `onunload`, and don't keep references to custom views.
  - Use `getActiveViewOfType()` or `workspace.activeEditor`, not `workspace.activeLeaf`.
  - Use the Vault API, not the Adapter API. Prefer `Vault.process` over `Vault.modify`, `FileManager.processFrontMatter` for frontmatter, and `getFileByPath`/`getFolderByPath` instead of scanning all files. Run user-supplied paths through `normalizePath()`.
  - Don't set default hotkeys on commands. Use `checkCallback`/`editorCallback` when a command only applies sometimes.
- UI text: sentence case, `new Setting(...).setHeading()` instead of `<h1>`/`<h2>`, no "settings" in settings headings, and no top-level heading in the settings tab.
