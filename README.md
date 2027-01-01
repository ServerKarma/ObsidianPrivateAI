# Private Local AI for Obsidian

[![Latest release](https://img.shields.io/github/v/release/ServerKarma/ObsidianPrivateAI?label=release)](https://github.com/ServerKarma/ObsidianPrivateAI/releases/latest)
[![Build](https://github.com/ServerKarma/ObsidianPrivateAI/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/ServerKarma/ObsidianPrivateAI/actions/workflows/build.yml)
[![Tests](https://github.com/ServerKarma/ObsidianPrivateAI/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/ServerKarma/ObsidianPrivateAI/actions/workflows/test.yml)

![Private Local AI in Obsidian: asking a journal for help with a hard conversation, then asking what Mom wants for Christmas. The AI runs on your laptop and your notes never leave it.](img/readme/private-ai.gif)

**Chat with your Obsidian notes using a private, local AI that runs on your own computer. Your notes never leave it.**

Private Local AI is an offline AI chat for Obsidian: a local LLM searches and reads your vault for you, and no note is ever sent to the cloud.

Your journal, your health notes, your finances, the things you only ever wrote down for yourself: those are the notes an AI could help with most, and the ones you'd least want to send to someone else's servers. Private Local AI lets you ask about them anyway, because the model runs locally in [LM Studio](https://lmstudio.ai/), [Ollama](https://ollama.com/), [llama.cpp](https://github.com/ggml-org/llama.cpp) or [Jan](https://jan.ai/), and nothing is sent to the cloud.

* ✅ **Local AI.** The model runs on your hardware. No cloud service, no account, no subscription.
* ✅ **Your notes stay on your device.** The plugin talks to one place only: the local AI server you set up.
* ✅ **No analytics, no tracking, no telemetry.**
* ✅ **Works offline.** Once a model is downloaded you don't need an internet connection.
* ✅ **Free and open source.** You can read exactly what it does.

## What you can do with it

Ask in plain language. The AI looks through your notes itself, answers, and shows you which notes it read.

- **Talk things through.** "I argued with Sam. Read my journal and help me plan what to say."
- **Get a second view.** "My partner was short with me yesterday. Help me think of other reasons they may have reacted that way."
- **Find what you once wrote down.** "What does Mom want for Christmas?" "When did I replace the water heater?" "When did I first meet Jacob?"
- **Pull your thinking together.** "What did I write about machine learning?" "What did we decide in my meeting notes?"
- **Have it do the filing.** "Make a note in Projects called Garden with a checklist for spring planting." "Move my 2023 trip notes into Archive/Travel." It asks before it changes anything.

## Private Local AI vs. cloud AI for Obsidian

Looking for a private Obsidian AI, or an offline ChatGPT for your notes? Here is how Private Local AI compares with the two usual alternatives: an Obsidian AI plugin that uses a cloud model (OpenAI, Anthropic, Google and others), and copying notes into a chatbot website.

| | Private Local AI | Obsidian plugin with a cloud model | Pasting notes into a chatbot website |
| --- | --- | --- | --- |
| **Where your notes go** | Nowhere. The model runs on your computer. | To the AI provider, with each question. | To the AI provider, and into that chat's history. |
| **Account or API key** | None. | An API key or a paid plan. | An account. |
| **Cost** | Free. You use your own hardware. | Pay per use, or a monthly plan. | Free tier with limits, or a monthly plan. |
| **Works offline** | Yes, once a model is downloaded. | No. | No. |
| **Telemetry** | None. | Depends on the plugin and the provider. | The provider's own logging and analytics. |
| **Searches your vault itself** | Yes, and it shows which notes it read. | Many chat plugins do. | No. You pick and paste the notes. |
| **Changes to your notes** | Only after you click Allow on each one. | Depends on the plugin. | None. You copy answers back by hand. |
| **Answer quality** | Good with a small local model; better with more memory or a GPU. | The largest models available. | The largest models available. |
| **Speed** | Depends on your computer. | Fast. | Fast. |

The trade is honest: cloud models are bigger, faster and know more, so they can give better answers to hard questions. Private Local AI is for the notes you would rather not send to anyone, such as a journal, health notes or finances, where keeping them on your own computer matters more than the largest model.

Several popular Obsidian AI plugins, such as [Copilot](https://github.com/logancyang/obsidian-copilot) and [Smart Connections](https://github.com/brianpetro/obsidian-smart-connections), can also work with local models when you set them up that way, and Smart Connections builds its embeddings locally by default. Private Local AI is built only for local models, so there is no cloud setting to switch on by mistake, and it needs no embeddings index at all.

## Privacy, in detail

Privacy is the point of this plugin, so here is exactly what it does and doesn't do.

- **One connection, and you choose it.** The plugin only connects to the address in its **API endpoint** setting. By default that is LM Studio on the same computer (`http://localhost:1234`); picking Ollama, llama.cpp or Jan under **Local server** switches it to that app's address on the same computer. The setup wizard only checks those usual `localhost` addresses. It doesn't call any other service.
- **No cloud AI.** There is no built-in OpenAI, Anthropic, Google or other hosted model, and no API key to one.
- **Nothing is collected.** No analytics, usage statistics, crash reports or tracking of any kind.
- **No way in from outside.** The tools the AI uses to search and read your vault live inside the plugin and are used only by the chat. They open no network port, so no other app can reach your notes through them.
- **Keep the AI out of what you choose.** List folders and file patterns under **Files the AI can't see** and the AI can't search or read them.
- **Read-only until you say otherwise.** The AI can only search and read. Creating, editing, moving and deleting notes is off until you turn it on, and even then every single change shows you what will happen and waits for you to click Allow. Deleted notes go to the trash.
- **Chats stay local too.** Saved chats are kept in your vault's config folder (`.obsidian/private-ai/chats`) on your device, not in your notes. You can delete them or turn saving off.
- **No index of your notes anywhere else.** Search runs over the files on disk. There is no embeddings database and nothing is uploaded to build one.

Two things are in your hands:

- If you change the API endpoint to a server on another machine, your questions and the notes the AI reads go to that machine. Keep it on `localhost` to keep everything on your computer.
- The review request and links only open a web page when you click them.

## Getting started

You need Obsidian on a Mac or Windows computer, and a local AI server to run the model: [LM Studio](https://lmstudio.ai/), [Ollama](https://ollama.com/), [llama.cpp](https://github.com/ggml-org/llama.cpp) or [Jan](https://jan.ai/).

1. In Obsidian, go to **Settings > Community plugins > Browse**, search for `Private Local AI`, then click **Install** and **Enable**.
2. Install your local AI server, download a model, and start it.
3. The setup wizard opens the first time. It finds LM Studio, Ollama, llama.cpp or Jan running on this computer, suggests a model that suits its memory, and asks it a test question. You can run it again from the plugin's options or the command palette (**Set up local server and model**), or pick your **Local server** in the options yourself.
4. Open the Private Local AI chat and ask something.

| Server | Default endpoint | Notes |
| --- | --- | --- |
| LM Studio | `http://localhost:1234/v1/chat/completions` | Turn on the server in the Developer tab and enable CORS. Private Local AI loads a model for you if none is loaded. |
| Ollama | `http://localhost:11434/v1/chat/completions` | Works out of the box. Download a model with `ollama pull gemma4:e4b`. Ollama's default context on machines with under 24 GB of VRAM is 4k tokens, which is tight for the agent: raise **Context length** in the Ollama app settings, or set `OLLAMA_CONTEXT_LENGTH`, to 32k or more. |
| llama.cpp | `http://localhost:8080/v1/chat/completions` | Start `llama-server` with `--jinja` so the model can call tools, and `-c 32768` or more. |
| Jan | `http://localhost:1337/v1/chat/completions` | Start the Local API Server in Jan's settings with CORS on. If you set an API key there, enter it in Private Local AI too. |
| Other | your server's `/v1/chat/completions` | Any OpenAI-compatible server with tool calling. |

Private Local AI reads which models are downloaded, which one is loaded, whether it can use tools and images, and its context length from LM Studio, Ollama and llama.cpp. Jan and other servers don't report a context length, so Private Local AI uses the model you pick, sends the whole chat, and only makes room by summarizing older messages once the server says a request is too long.

Pick a model that supports tool use and, to read and describe images, vision. These run on an Apple-silicon MacBook (M1 or later):

- **Gemma 4 E4B** (recommended) for 16 GB of memory or more
- **Gemma 4 E2B** for 8 GB of memory, such as a base MacBook Air M1

If no model is loaded when you send a message, Private Local AI picks the smallest downloaded model that can use tools, and LM Studio or Ollama loads it. On Ollama these are `gemma4:e4b` and `gemma4:e2b`. If the server isn't running or the model can't use tools, the chat tells you what to do.

## How it looks

Ask a question and the AI searches and reads your notes, then answers and lists the notes it read.

![The chat answering "When did I replace the water heater?" from a note in the vault](img/readme/chat.png)

Changes to your vault always wait for you. The dialog shows exactly what will be written, and nothing happens until you click Allow.

![The confirmation dialog showing a new note's content with Deny and Allow buttons](img/readme/confirm.png)

![Private Local AI answering a question from the notes, then asking before it creates a new note](img/readme/demo.gif)

## More features

- **Open note context**: The AI knows which notes you have open, so you can ask about "this note".
- **Ask about this note**: Right-click a note (in the editor or the file list) or some selected text to summarize it, find related notes, or turn it into a task list. The same actions are in the command palette. Each one starts a new chat about that note.
- **Research agents**: For a question that spans many notes, the AI can send out up to four small helpers that search and read the vault on their own, read-only, and bring back just the evidence. The notes they go through stay out of the chat's context, so long chats keep their room. They run on the same local model.
- **Find by tag**: Ask about your `#meeting` notes and the AI limits its search to notes with that tag.
- **PDFs and canvases**: The agent searches and reads the text of PDFs and Canvas files too. PDF text is read on your device by the PDF reader built into Obsidian, once per file, and cached in the plugin folder. Scanned PDFs without a text layer have no text to find.
- **Images**: Optionally, a local vision model reads the text in your images and describes what they show in detail, once, so searches can find them by either. The results are cached in the plugin folder.
- **Chat history**: Reopen earlier chats from the History button and pick up where you left off.
- **Prompt templates**: Save prompts you use often as notes in a `Prompts` folder, then type `/` in the chat box to pick one. Manage them from a window in settings, or edit them like any other note.
- **Your preferences**: Tell the AI how you'd like it to respond, once, in settings.
- **Easy model swapping**: Choose any model you've downloaded in LM Studio, Ollama or Jan.

![Easy and powerful configuration](img/config.png)

**Review request:** after you've had a few answers from the chat (five answered questions and at least an hour with the plugin), Private Local AI shows a pop-up asking you to leave a review. Choosing "Maybe later" or closing it brings it back after at least three days and three more answers. Leaving a review, starring the repository, or choosing "I already left a review" stops it for good. The pop-up is built into the plugin, loads nothing over the network, and only opens the review page or GitHub in your browser if you click those buttons.

## How it works

Everything inside the box runs on your computer.

```
┌ your computer ─────────────────────────────────────────────────────────────┐
│ Chat view ──► Pi agent loop (pi-agent-core + pi-ai) ──► local AI server     │
│                   │                                                         │
│                   ▼  tool calls over MCP (in-process only, no network port) │
│           Built-in MCP server ──► vault tools ──► BM25 + grep over notes    │
└─────────────────────────────────────────────────────────────────────────────┘
```

- The agent loop is the open-source [Pi](https://github.com/badlogic/pi-mono) harness. It talks to LM Studio, Ollama, llama.cpp or Jan over their OpenAI-compatible API.
- The AI finds notes with BM25 ranked search plus grep over the files on disk, so there's no embedding model to load and no index to rebuild.
- For broad questions the agent sends out research agents: short-lived Pi agents with their own context and only the search and read tools. Up to three run at once (a server that handles one request at a time queues them), and only their short reports reach the chat.
- The vault tools live in an MCP server inside the plugin. It runs in-process and is used only by the chat.

## Development

### Tests

- `npm test` runs the unit and integration tests (Vitest). The agent stack under `src/agent/` has no Obsidian dependency, so the agent loop, MCP server, tools and search are tested in plain Node against an in-memory vault and a scripted model, plus a fake OpenAI-compatible server.
- `npm run eval` boots real Obsidian with the test vault via wdio-obsidian-service. The model is scripted, so it needs no LM Studio.
- `npm run eval:live` is a manual suite against a real LM Studio (`tests/e2e/live/`). Start LM Studio and its local server first. It checks that a model is loaded when none is, that the loaded model is reused, and that models without tool support or vision produce a clear message. It loads and unloads models and puts back what was loaded afterwards. The no-tools and no-vision cases are skipped unless such a model is downloaded (or named in `LIVE_NO_TOOLS_MODEL` / `LIVE_NO_VISION_MODEL`). Set `LMSTUDIO_URL` if the server is not at `http://localhost:1234`.
- `npm run screenshots` recaptures the README screenshots and `demo.gif` in `img/readme/` from real Obsidian, using the demo notes in `tests/e2e/vault` and a scripted model. On Linux run it as `xvfb-run -a -s "-screen 0 1280x800x24" npm run screenshots` (the GIF needs ffmpeg).
- The demo at the top of this README is recorded the same way from `tests/e2e/demo/`: `DEMO=promo xvfb-run -a -s "-screen 0 1280x720x24" npx wdio run tests/e2e/demo/wdio.demo.conf.mts`, then `node tests/e2e/demo/promo.render.mjs` adds the title cards and captions and writes `img/readme/private-ai.gif`.

### Releases

Releases are automatic. Every push to `main` runs the **Auto release** workflow (`.github/workflows/auto-release.yml`): it bumps the patch version in `manifest.json` and `package.json` if the current one is already released, builds the plugin, runs the unit tests, then tags the commit and publishes a GitHub release with `main.js`, `manifest.json` and `styles.css`. Nothing is released if the build or tests fail.

### Contributing

Contributions are welcome! Please feel free to submit issues and pull requests.

### Attributions

This project respects and is compatible with the original licenses of all code and dependencies used:

### Development Tools
- **[esbuild](https://esbuild.github.io/)** - MIT License - Used for bundling the plugin
- **[TypeScript](https://www.typescriptlang.org/)** - Apache-2.0 License - Used for type safety
- **[Obsidian API](https://github.com/obsidianmd/obsidian-api)** - MIT License - Official Obsidian plugin API

### Runtime libraries
- **[Pi](https://github.com/badlogic/pi-mono)** (`@mariozechner/pi-agent-core`, `@mariozechner/pi-ai`) - MIT License - Agent loop and LLM client
- **[MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)** - MIT License - Built-in MCP server
- **[TypeBox](https://github.com/sinclairzx81/typebox)** - MIT License - Tool schemas

### Dependencies
All development dependencies are used under their respective open-source licenses (MIT, Apache-2.0, ISC, BSD) and are properly externalized in the build process.

### Third-Party Services
This plugin integrates with local LLM services but does not include any of their code:
- **[LM Studio](https://lmstudio.ai/)** - Proprietary - Local LLM interface
- **[Ollama](https://ollama.com/)** - MIT License - Local LLM server
- **[llama.cpp](https://github.com/ggml-org/llama.cpp)** - MIT License - Local LLM server
- **[Jan](https://jan.ai/)** - Open source - Local LLM interface

### License

This project is licensed under the [MIT License](LICENSE.md).
