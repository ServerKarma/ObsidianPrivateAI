import { App, DropdownComponent, Notice, Plugin, PluginSettingTab, SettingDefinitionItem, TFile, WorkspaceLeaf } from 'obsidian';
import { ChatView } from './views/ChatView';
import { NOTE_ACTIONS, NoteActionId, NoteTarget, buildNoteActionPrompt } from './views/noteActions';
import { LoggingUtility } from './utils/LoggingUtility';
import { AgentRuntime } from './agent/obsidian/AgentRuntime';
import { ChatAgentError, NO_TOOL_ROUND_LIMIT, PiChatAgent } from './agent/pi/PiChatAgent';
import { imageResultMessage, imagesUnavailableMessage, noModelsMessage, noToolSupportMessage, noVisionMessage, serverOfflineMessage } from './services/modelGuidance';
import { guessServerType, isPresetEndpoint, isServerType, SERVER_CHOICES, ServerType, serverProfile } from './services/localServers';
import { remoteServerWarning } from './services/serverLocation';
import { ImageTextExtractor } from './services/ImageTextExtractor';
import { CleanupResult, removeLegacyEmbeddingFiles } from './services/LegacyEmbeddingCleanup';
import { isSafeTemplatesFolder, PromptTemplate, templateName, templatesFolder } from './views/promptTemplates';
import { PromptTemplateStore } from './services/PromptTemplateStore';
import { PromptTemplatesModal } from './views/PromptTemplatesModal';
import { CHAT_RETENTION_CHOICES, ChatHistory, chatHistoryDir, legacyChatDirs } from './services/ChatHistory';
import '../styles.css';
import manifest from '../manifest.json';
import { ReviewModal, ReviewModalChoice } from './views/ReviewModal';
import { SetupWizardModal, WizardChoice } from './views/SetupWizardModal';
import { GITHUB_REPO_URL, REVIEW_MODAL_DELAY_MS, REVIEW_PAGE_URL, shouldShowReviewPrompt } from './services/reviewPrompt';

export const CHAT_VIEW_TYPE = 'local-llm-chat-view';

export interface LocalLLMSettings {
	/** Which local server the endpoint belongs to (LM Studio, Ollama, llama.cpp, Jan or another OpenAI-compatible one). */
	serverType: ServerType;
	apiEndpoint: string;
	// User preferences appended to the agent's system prompt
	systemPrompt: string;
	// Model setting (optional - if not set, the first loaded chat model is used)
	model?: string;
	// API key (optional) - if specified, sent as a Bearer token
	apiKey?: string;
	enableDeveloperLogging: boolean;
	// Agent (Pi harness) settings
	allowNoteChanges: boolean;
	maxToolRounds: number;
	// Image processing settings
	enableImageTextExtraction: boolean;
	// Files the agent can't see
	excludedFolders: string[];
	excludedFilePatterns: string[];
	// Vault folder of the prompt notes offered by typing "/" in the chat box
	promptTemplatesFolder: string;
	// Keep chats (in .obsidian/private-ai/chats) so they can be reopened from the History list
	saveChatHistory: boolean;
	// Days to keep saved chats; 0 keeps them indefinitely
	chatRetentionDays: number;
	// Review prompt tracking
	usageTimeMs: number;
	lastUsageStartTimestamp: number | null;
	lastReviewPromptTimestamp: number | null;
	reviewLinkClicked: boolean;
	successfulChats: number;
	successfulChatsAtLastReviewPrompt: number;
	/** The setup wizard opens by itself once, on the first start after install. */
	setupWizardShown: boolean;
}

/** The pre-agent default prompt; replaced with an empty preference on load. */
const LEGACY_DEFAULT_SYSTEM_PROMPT = "You are a helpful assistant with access to the user's Obsidian vault. When provided with context from their notes, use that information to provide more accurate and relevant responses. Reference specific notes when appropriate, but focus on answering the user's question clearly and concisely.";

/** Settings that no longer exist (the embedding pipeline, the old MCP listener, and the model parameters the local server now decides), dropped from data.json on load. */
/** Tool rounds per question: enough for long research by default. */
const DEFAULT_TOOL_ROUNDS = 50;
/** The default before long research; a saved value equal to it is moved to the new default. */
const LEGACY_DEFAULT_TOOL_ROUNDS = 8;
const TOOL_ROUND_CHOICES = [10, 25, 50, 100, 200, NO_TOOL_ROUND_LIMIT];

const REMOVED_SETTINGS = ['searchMaxResults', 'searchContextPercentage', 'searchThreshold', 'enableRAG', 'ragThreshold', 'ragMaxResults', 'embeddingEndpoint', 'embeddingModel', 'contextMode', 'mcpServerEnabled', 'mcpServerPort', 'mcpServerToken', 'contextWindow', 'maxTokens', 'temperature'];

export const DEFAULT_SETTINGS: LocalLLMSettings = {
	serverType: 'lmstudio',
	apiEndpoint: 'http://localhost:1234/v1/chat/completions',
	systemPrompt: '',
	enableDeveloperLogging: false,
	// Read-only until the user turns this on (the agent asks the first time it wants to change a note)
	allowNoteChanges: false,
	maxToolRounds: DEFAULT_TOOL_ROUNDS,
	enableImageTextExtraction: true,
	excludedFolders: [],
	excludedFilePatterns: [],
	promptTemplatesFolder: 'Prompts',
	saveChatHistory: true,
	chatRetentionDays: 0,
	usageTimeMs: 0,
	lastUsageStartTimestamp: null,
	lastReviewPromptTimestamp: null,
	reviewLinkClicked: false,
	successfulChats: 0,
	successfulChatsAtLastReviewPrompt: 0,
	setupWizardShown: false
};

export default class LocalLLMPlugin extends Plugin {
	settings: LocalLLMSettings;
	/** Saved chats, in .obsidian/private-ai/chats (never in the notes, and outside the plugin folder so updates can't remove them). */
	chatHistory: ChatHistory;
	agentRuntime: AgentRuntime;
	private llmService: unknown; // LLMService instance for image processing
	private imageProcessing: AbortController | null = null;
	private usageTrackingIntervalId: number | null = null;
	private reviewModalOpen = false;
	promptTemplates: PromptTemplateStore;
	/** Templates saved in data.json by earlier builds of this feature, moved into notes on start. */
	private legacyTemplates: PromptTemplate[] = [];
	private setupWizard: SetupWizardModal | null = null;
	private settingTab: LocalLLMSettingTab | null = null;

	async onload() {
		LoggingUtility.initialize();

		await this.loadSettings();
		this.startUsageTracking();

		// Set developer logging based on settings
		LoggingUtility.setDeveloperLoggingEnabled(this.settings.enableDeveloperLogging);

		// Create LLM service for image processing
		const { createLLMService } = await import('./services/LLMService');
		this.llmService = createLLMService({
			apiEndpoint: this.settings.apiEndpoint,
			serverType: this.settings.serverType,
			apiKey: this.settings.apiKey,
			systemPrompt: this.settings.systemPrompt,
			model: this.settings.model
		});

		// Chats live outside the plugin folder, which an uninstall deletes and a reinstall replaces.
		const configDir = this.app.vault.configDir;
		this.chatHistory = new ChatHistory(
			this.app.vault.adapter,
			chatHistoryDir(configDir, this.manifest.id),
			legacyChatDirs(configDir, this.manifest.id, this.manifest.dir, await this.otherInstallFolders())
		);

		// Agent runtime: BM25/grep search, vault tools and the built-in MCP server
		this.agentRuntime = new AgentRuntime({
			app: this.app,
			version: this.manifest.version,
			pluginDir: this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`,
			// The prompt templates folder is for the "/" menu, not for answers.
			settings: () => ({
				...this.settings,
				excludedFolders: [...(this.settings.excludedFolders ?? []), templatesFolder(this.settings.promptTemplatesFolder)]
			}),
			enableNoteChanges: async () => {
				this.settings.allowNoteChanges = true;
				await this.saveSettings();
			},
			// Read-only: lets the agent look things up in earlier chats when a question needs it.
			pastChats: {
				chats: async () => {
					if (this.settings.saveChatHistory === false) return null;
					const out = [];
					for (const summary of await this.chatHistory.list()) {
						const chat = await this.chatHistory.load(summary.id);
						if (chat) out.push(chat);
					}
					return out;
				}
			},
			log: (message, error) => LoggingUtility.error(message, error)
		});
		try {
			await this.agentRuntime.init();
		} catch (error) {
			LoggingUtility.error('Failed to start the agent runtime:', error);
		}

		this.promptTemplates = new PromptTemplateStore(this.app, () => this.settings.promptTemplatesFolder);
		this.promptTemplates.watch((ref) => this.registerEvent(ref));

		this.app.workspace.onLayoutReady(async () => {
			// First start after install: help find the local server and a model.
			if (!this.settings.setupWizardShown) this.openSetupWizard();
			await this.migrateLegacyTemplates();
			await this.promptTemplates.load();
			await this.removeLegacyVectorStore();
			await this.applyChatRetention();
			await this.agentRuntime.warmIndex();
			if (this.settings.enableImageTextExtraction && this.agentRuntime.pendingImages().length > 0) {
				void this.processImages(true);
			}
		});

		// Register the view
		this.registerView(
			CHAT_VIEW_TYPE,
			(leaf) => new ChatView(leaf, this)
		);

		// Add ribbon icon to open chat
		this.addRibbonIcon('sparkles', 'Open private AI', () => {
			void this.activateView();
		});

		// Add command to open chat
		this.addCommand({
			id: 'open-local-llm-chat',
			name: 'Open',
			callback: () => {
				void this.activateView();
			}
		});

		this.addCommand({
			id: 'run-setup-wizard',
			name: 'Set up local server and model',
			callback: () => this.openSetupWizard()
		});

		this.addCommand({
			id: 'process-images',
			name: 'Read and describe images now',
			callback: () => {
				void this.processImages(false);
			}
		});

		this.addCommand({
			id: 'manage-prompt-templates',
			name: 'Manage prompt templates',
			callback: () => this.openPromptTemplates()
		});

		this.registerNoteActions();

		// Add settings tab
		this.settingTab = new LocalLLMSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
	}

	/** Opens the setup wizard: finds a local server on this computer, picks a model and asks it a test question. */
	openSetupWizard(): void {
		if (this.setupWizard) return;
		this.setupWizard = new SetupWizardModal(this.app, {
			current: { serverType: this.settings.serverType, apiKey: this.settings.apiKey },
			apply: (choice) => this.applySetup(choice),
			openChat: () => void this.activateView(),
			onClosed: () => {
				this.setupWizard = null;
				if (!this.settings.setupWizardShown) {
					this.settings.setupWizardShown = true;
					void this.saveSettings();
				}
			},
		});
		this.setupWizard.open();
	}

	/** Closes the setup wizard if it is open. */
	closeSetupWizard(): void {
		this.setupWizard?.close();
	}

	/** Saves the server and model picked in the setup wizard. */
	private async applySetup(choice: WizardChoice): Promise<void> {
		if (choice.serverType !== this.settings.serverType) this.settings.apiKey = undefined;
		this.settings.serverType = choice.serverType;
		this.settings.apiEndpoint = choice.apiEndpoint;
		this.settings.model = choice.model;
		this.settings.setupWizardShown = true;
		await this.saveSettings();
		// The options page names the server in its descriptions; redraw it for the new one.
		this.settingTab?.update();
	}

	/** Opens the window for adding and editing the "/" prompt templates. */
	openPromptTemplates(onClosed?: () => void): void {
		new PromptTemplatesModal(this.app, this.promptTemplates, onClosed).open();
	}

	/** Moves templates kept in data.json by earlier builds into notes, then drops them from settings. */
	private async migrateLegacyTemplates(): Promise<void> {
		if (this.legacyTemplates.length === 0) return;
		await this.promptTemplates.load();
		for (const t of this.legacyTemplates) {
			const name = templateName(t.name);
			if (!name || !t.prompt.trim()) continue;
			if (this.promptTemplates.list.some(existing => existing.name.toLowerCase() === name.toLowerCase())) continue;
			try {
				await this.promptTemplates.save({ name, prompt: t.prompt });
			} catch (error) {
				LoggingUtility.error(`Could not move prompt template ${name} into a note:`, error);
				return; // Keep them in settings and try again next time.
			}
		}
		this.legacyTemplates = [];
		const data = await this.readSavedData();
		delete data.promptTemplates;
		await this.saveData(Object.assign(data, this.settings));
	}

	onunload() {
		LoggingUtility.log('Unloading Private Local AI Chat plugin');
		this.imageProcessing?.abort();
		void this.shutdown();
	}

	/** Saves usage time and stops the agent; onunload can't wait for it. */
	private async shutdown(): Promise<void> {
		await this.flushUsageTracking();
		await this.agentRuntime?.shutdown();
	}

	/** Other folders in the plugins folder that hold a copy of this plugin (same id), where older versions may have saved chats. */
	private async otherInstallFolders(): Promise<string[]> {
		const adapter = this.app.vault.adapter;
		try {
			const { folders } = await adapter.list(`${this.app.vault.configDir}/plugins`);
			const out: string[] = [];
			for (const folder of folders) {
				const manifestPath = `${folder}/manifest.json`;
				if (!(await adapter.exists(manifestPath))) continue;
				try {
					const manifest: unknown = JSON.parse(await adapter.read(manifestPath));
					if ((manifest as { id?: unknown })?.id === this.manifest.id) out.push(folder);
				} catch {
					// Not a readable manifest: not ours.
				}
			}
			return out;
		} catch {
			return [];
		}
	}

	/** Deletes saved chats older than the "Keep chats for" setting. Returns how many were removed. */
	async applyChatRetention(): Promise<number> {
		try {
			return (await this.chatHistory?.removeOlderThan(this.settings.chatRetentionDays ?? 0)) ?? 0;
		} catch (error) {
			LoggingUtility.error('Could not remove old saved chats:', error);
			return 0;
		}
	}

	/** Changes how long chats are kept and removes the ones now past it. Returns how many were removed. */
	async setChatRetention(days: number): Promise<number> {
		this.settings.chatRetentionDays = days;
		await this.saveSettings();
		return this.applyChatRetention();
	}

	/** data.json as saved, which may hold settings from older versions. */
	private async readSavedData(): Promise<Record<string, unknown>> {
		const data: unknown = await this.loadData();
		return data && typeof data === 'object' ? data as Record<string, unknown> : {};
	}

	async loadSettings() {
		const data = await this.readSavedData();
		let changed = false;
		if (Object.keys(data).length > 0 && data.setupWizardShown === undefined) {
			// Installed before the wizard existed and already set up: don't pop it up.
			data.setupWizardShown = true;
			changed = true;
		}
		for (const key of REMOVED_SETTINGS) {
			if (key in data) {
				delete data[key];
				changed = true;
			}
		}
		if (data.systemPrompt === LEGACY_DEFAULT_SYSTEM_PROMPT) {
			data.systemPrompt = '';
			changed = true;
		}
		if (!isServerType(data.serverType)) {
			// Saved before the server choice existed: tell it from the endpoint's port.
			data.serverType = guessServerType(typeof data.apiEndpoint === 'string' ? data.apiEndpoint : DEFAULT_SETTINGS.apiEndpoint);
			changed = true;
		}
		if (data.maxToolRounds === LEGACY_DEFAULT_TOOL_ROUNDS) {
			// The old default was too low for long research; a value someone picked is kept.
			data.maxToolRounds = DEFAULT_TOOL_ROUNDS;
			changed = true;
		}
		if (Array.isArray(data.promptTemplates) && data.promptTemplates.length === 0) {
			delete data.promptTemplates;
			changed = true;
		}
		if (data.promptTemplatesFolder !== undefined && !isSafeTemplatesFolder(data.promptTemplatesFolder)) {
			data.promptTemplatesFolder = DEFAULT_SETTINGS.promptTemplatesFolder;
			changed = true;
		}
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
		const savedTemplates: unknown[] = Array.isArray(data.promptTemplates) ? (data.promptTemplates as unknown[]) : [];
		this.legacyTemplates = savedTemplates
			.filter((t): t is PromptTemplate => !!t && typeof (t as PromptTemplate).name === 'string' && typeof (t as PromptTemplate).prompt === 'string')
			.map((t) => ({ name: t.name, prompt: t.prompt }));
		delete (this.settings as unknown as Record<string, unknown>).promptTemplates;
		if (changed) {
			await this.saveData(this.settings);
		}
	}

	/** A Pi agent for one chat view; it reaches the vault through the built-in MCP server. */
	createChatAgent(): PiChatAgent {
		return new PiChatAgent({
			settings: () => ({
				apiEndpoint: this.settings.apiEndpoint,
				apiKey: this.settings.apiKey,
				model: this.settings.model,
				systemPrompt: this.settings.systemPrompt,
				maxToolRounds: this.settings.maxToolRounds
			}),
			loadTools: () => this.agentRuntime.loadAgentTools(),
			resolveModel: async () => {
				// Checked before every message, so the user gets instructions instead of a raw network error.
				const { createLLMService } = await import('./services/LLMService');
				const status = await createLLMService({
					apiEndpoint: this.settings.apiEndpoint,
					serverType: this.settings.serverType,
					apiKey: this.settings.apiKey,
					model: this.settings.model
				}).getServerStatus('tools');
				if (status.state === 'offline') throw new ChatAgentError(serverOfflineMessage(this.settings.apiEndpoint, this.settings.serverType));
				if (status.state === 'no-models') throw new ChatAgentError(noModelsMessage(this.settings.serverType));
				if (status.state !== 'ready') return undefined;
				if (status.model.toolUse === false) throw new ChatAgentError(noToolSupportMessage(status.model.id, this.settings.serverType));
				// The context length the server loaded the model with, when it reports one. The chat
				// warns when it is small, or when a chat nears it.
				return { id: status.model.id, contextWindow: status.model.contextLength };
			},
			// Older messages of a long chat are summarized by the same local model, on the same server.
			summarize: async (messages, modelId) => {
				const { createLLMService } = await import('./services/LLMService');
				return createLLMService({
					apiEndpoint: this.settings.apiEndpoint,
					serverType: this.settings.serverType,
					apiKey: this.settings.apiKey,
					model: modelId
				}).complete(messages);
			}
		});
	}

	/** Reads text out of images with the vision model so search can find it. */
	async processImages(background: boolean): Promise<void> {
		if (this.imageProcessing) {
			if (!background) new Notice('Images are already being read.');
			return;
		}
		const controller = new AbortController();
		this.imageProcessing = controller;
		try {
			const { createLLMService } = await import('./services/LLMService');
			const connection = { apiEndpoint: this.settings.apiEndpoint, serverType: this.settings.serverType, apiKey: this.settings.apiKey, model: this.settings.model };
			const status = await createLLMService(connection).getServerStatus('vision');
			if (status.state === 'offline' || status.state === 'no-models') {
				if (!background) new Notice(imagesUnavailableMessage(status.state, this.settings.serverType), 8000);
				return;
			}
			let visionKnown = false;
			if (status.state === 'ready') {
				if (status.model.vision === false) {
					if (!background) new Notice(noVisionMessage(status.model.id, this.settings.serverType), 10000);
					return;
				}
				// On startup, don't make the server load a model just to read images.
				if (background && !status.model.loaded) return;
				visionKnown = status.model.vision === true;
				connection.model = status.model.id;
			}
			const extractor = new ImageTextExtractor(createLLMService({
				...connection,
				systemPrompt: this.settings.systemPrompt
			}), this.app);
			// Servers that don't report capabilities are asked to describe a test image instead.
			if (!visionKnown && !(await extractor.checkVisionCapabilities())?.supportsVision) {
				if (!background) {
					new Notice(`Vision model required: load a vision model (like Gemma 4) in ${serverProfile(this.settings.serverType).name} to read and describe images.`, 8000);
				}
				return;
			}
			const result = await this.agentRuntime.processImages(extractor, (done, total, path) => {
				LoggingUtility.log(`Reading image ${done}/${total}: ${path}`);
			}, controller.signal, !background); // a manual run also re-reads images that had no text
			if (!background || result.processed > 0) {
				new Notice(imageResultMessage(result), result.failed ? 8000 : undefined);
			}
		} catch (error) {
			LoggingUtility.error('Image processing failed:', error);
			if (!background) new Notice(`Image processing failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			this.imageProcessing = null;
		}
	}

	/**
	 * Deletes the index files the old embedding pipeline left on disk (SQLite DB and the
	 * older JSON embedding files). Runs on every start, so anything that could not be
	 * removed once is retried next time; it does nothing once they are gone.
	 */
	async removeLegacyVectorStore(): Promise<CleanupResult> {
		const pluginDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
		const result = await removeLegacyEmbeddingFiles(this.app.vault.adapter, {
			configDir: this.app.vault.configDir,
			pluginDir,
			pluginId: this.manifest.id
		});
		for (const error of result.errors) {
			LoggingUtility.warn('Could not remove old embedding files:', error);
		}
		if (result.removedFiles.length > 0) {
			LoggingUtility.log('Removed old embedding files:', result.removedFiles, result.removedFolders);
			const mb = result.bytesFreed / (1024 * 1024);
			new Notice(`Private Local AI no longer uses embeddings. Removed the old search index${mb >= 0.1 ? ` (${mb.toFixed(1)} MB)` : ''}.`);
		}
		return result;
	}

	async saveSettings() {
		await this.saveData(this.settings);

		// Update developer logging setting
		LoggingUtility.setDeveloperLoggingEnabled(this.settings.enableDeveloperLogging);

		// Update LLM service config
		if (this.llmService) {
			const { createLLMService } = await import('./services/LLMService');
			this.llmService = createLLMService({
				apiEndpoint: this.settings.apiEndpoint,
				serverType: this.settings.serverType,
				apiKey: this.settings.apiKey,
				systemPrompt: this.settings.systemPrompt,
				model: this.settings.model
			});

		}

		for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)) {
			if (leaf.view instanceof ChatView) leaf.view.refreshServerNotice();
		}
	}

	private startUsageTracking() {
		if (this.settings.lastUsageStartTimestamp === null) {
			this.settings.lastUsageStartTimestamp = Date.now();
		}

		this.usageTrackingIntervalId = window.setInterval(() => {
			void this.updateUsage();
		}, 60 * 1000);
		this.registerInterval(this.usageTrackingIntervalId);

		void this.updateUsage();
	}

	private async updateUsage() {
		const now = Date.now();
		const lastStart = this.settings.lastUsageStartTimestamp;

		if (lastStart !== null && now > lastStart) {
			this.settings.usageTimeMs += now - lastStart;
		}

		this.settings.lastUsageStartTimestamp = now;
		await this.saveData(this.settings);
	}

	private async flushUsageTracking() {
		const now = Date.now();
		const lastStart = this.settings.lastUsageStartTimestamp;

		if (lastStart !== null && now > lastStart) {
			this.settings.usageTimeMs += now - lastStart;
		}

		this.settings.lastUsageStartTimestamp = null;
		await this.saveData(this.settings);
	}

	/**
	 * Called by the chat view each time an answer finishes without an error. The review ask is
	 * tied to these moments so it only ever follows a good experience.
	 */
	async recordSuccessfulChat(): Promise<void> {
		this.settings.successfulChats = (this.settings.successfulChats ?? 0) + 1;
		await this.saveData(this.settings);
		if (this.reviewModalOpen || !shouldShowReviewPrompt(this.settings, Date.now())) {
			return;
		}
		window.setTimeout(() => this.showReviewModal(), REVIEW_MODAL_DELAY_MS);
	}

	/** Opens the review modal now. Also used by the settings button for testing. */
	showReviewModal(): void {
		if (this.reviewModalOpen) return;
		this.reviewModalOpen = true;
		this.settings.lastReviewPromptTimestamp = Date.now();
		this.settings.successfulChatsAtLastReviewPrompt = this.settings.successfulChats ?? 0;
		void this.saveData(this.settings);
		new ReviewModal(this.app, this.settings.successfulChats ?? 0, (choice) => {
			this.reviewModalOpen = false;
			void this.handleReviewChoice(choice);
		}).open();
	}

	private async handleReviewChoice(choice: ReviewModalChoice): Promise<void> {
		if (choice === 'later') {
			// Snoozed: it comes back after more days and more answered chats.
			return;
		}
		if (choice === 'review') window.open(REVIEW_PAGE_URL, '_blank');
		if (choice === 'star') window.open(GITHUB_REPO_URL, '_blank');
		this.settings.reviewLinkClicked = true;
		await this.saveData(this.settings);
	}

	/** Right-click and command palette actions that ask the chat about a note or the selected text. */
	private registerNoteActions(): void {
		for (const action of NOTE_ACTIONS) {
			this.addCommand({
				id: `ask-${action.id}`,
				name: action.commandName,
				icon: action.icon,
				editorCheckCallback: (checking, editor, ctx) => {
					const file = ctx.file;
					if (!file || file.extension !== 'md') return false;
					if (!checking) {
						void this.askAboutNote(action.id, { path: file.path, basename: file.basename, selection: editor.getSelection() });
					}
					return true;
				}
			});
		}

		this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor, info) => {
			const file = info.file;
			if (!file || file.extension !== 'md') return;
			const selection = editor.getSelection();
			const hasSelection = selection.trim().length > 0;
			for (const action of NOTE_ACTIONS) {
				menu.addItem(item => item
					.setTitle(hasSelection ? action.selectionTitle : action.noteTitle)
					.setIcon(action.icon)
					.setSection('private-ai')
					.onClick(() => void this.askAboutNote(action.id, {
						path: file.path, basename: file.basename, selection: hasSelection ? selection : undefined
					})));
			}
		}));

		this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
			if (!(file instanceof TFile) || file.extension !== 'md') return;
			for (const action of NOTE_ACTIONS) {
				menu.addItem(item => item
					.setTitle(action.noteTitle)
					.setIcon(action.icon)
					.setSection('private-ai')
					.onClick(() => void this.askAboutNote(action.id, { path: file.path, basename: file.basename })));
			}
		}));
	}

	/** Opens the chat and asks it about the note (or the selection in it). */
	async askAboutNote(actionId: NoteActionId, target: NoteTarget): Promise<void> {
		await this.activateView();
		const view = this.app.workspace.getLeavesOfType(CHAT_VIEW_TYPE)[0]?.view;
		if (!(view instanceof ChatView)) return;
		try {
			await view.askAbout(buildNoteActionPrompt(actionId, target));
		} catch (error) {
			LoggingUtility.error('Could not ask about the note:', error);
		}
	}

	async activateView() {
		const { workspace } = this.app;

		let leaf: WorkspaceLeaf | null;
		const leaves = workspace.getLeavesOfType(CHAT_VIEW_TYPE);

		if (leaves.length > 0) {
			// A leaf with our view already exists, use that
			leaf = leaves[0];
		} else {
			// Create a new leaf in the right sidebar
			leaf = workspace.getRightLeaf(false);
			if (leaf) {
				await leaf.setViewState({
					type: CHAT_VIEW_TYPE,
					active: true,
				});
			}
		}

		// Reveal the leaf in case it is in a collapsed sidebar
		if (leaf) {
			await workspace.revealLeaf(leaf);
		}
	}
}

class LocalLLMSettingTab extends PluginSettingTab {
	plugin: LocalLLMPlugin;
	/** The Model dropdown, filled in once the server's model list arrives. */
	private modelDropdown: DropdownComponent | null = null;
	private templatesReload: number | null = null;

	constructor(app: App, plugin: LocalLLMPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** Declarative settings (Obsidian 1.13+), so every setting shows up in Obsidian's settings search. */
	getSettingDefinitions(): SettingDefinitionItem[] {
		const settings = this.plugin.settings;
		const server = serverProfile(settings.serverType);
		const save = () => this.plugin.saveSettings();
		const names = this.plugin.promptTemplates?.list.map(t => t.name.trim()).filter(Boolean) ?? [];
		const templatesSummary = names.length === 0
			? 'None yet.'
			: `${names.length} saved: ${names.slice(0, 4).map(n => '/' + n).join(', ')}${names.length > 4 ? ', …' : ''}`;
		const imageCache = this.plugin.agentRuntime?.imageCache;
		const imagesDesc = () => `Read and describe new or changed images now, and try again on images that gave nothing. ${imageCache ? `${imageCache.withTextCount} of ${imageCache.count} images are searchable so far.` : ''}`;

		return [
			{
				type: 'group',
				items: [
					{
						name: 'Setup wizard',
						desc: 'Find the local AI server running on this computer, choose a model that suits it, and try a test question.',
						aliases: ['first run', 'detect server'],
						render: (setting) => {
							setting.addButton(button => button
								.setButtonText('Run setup')
								.onClick(() => this.plugin.openSetupWizard()));
						},
					},
					{
						name: 'Local server',
						desc: 'The app that runs the AI model on this computer. Private Local AI only talks to the server at the endpoint below.',
						render: (setting) => {
							setting.addDropdown(dropdown => {
								for (const choice of SERVER_CHOICES) dropdown.addOption(choice.type, choice.label);
								dropdown.setValue(settings.serverType);
								dropdown.onChange(async (value) => {
									if (!isServerType(value)) return;
									settings.serverType = value;
									// Move to the new server's usual address, unless the user typed their own.
									if (isPresetEndpoint(settings.apiEndpoint)) {
										settings.apiEndpoint = serverProfile(value).defaultEndpoint;
									}
									// A model name from one server means nothing to another.
									settings.model = undefined;
									await save();
									this.update();
								});
							});
						},
					},
					{
						name: 'API endpoint',
						desc: `The OpenAI-compatible chat completions URL of ${server.name}.`,
						render: (setting) => {
							const warning = setting.descEl.createDiv({ cls: 'local-llm-remote-server-warning' });
							const showWarning = (endpoint: string) => {
								const text = remoteServerWarning(endpoint);
								warning.setText(text ?? '');
								warning.toggleClass('local-llm-hidden', text === null);
							};
							showWarning(settings.apiEndpoint);
							setting.addText(text => text
								.setPlaceholder(server.defaultEndpoint)
								.setValue(settings.apiEndpoint)
								.onChange(async (value) => {
									settings.apiEndpoint = value;
									showWarning(value);
									await save();
								}));
						},
					},
					{
						name: 'API key',
						desc: server.apiKeyHelp,
						render: (setting) => {
							setting.addText(text => text
								.setPlaceholder('Enter API key')
								.setValue(settings.apiKey ?? '')
								.onChange(async (value) => {
									const trimmed = value.trim();
									settings.apiKey = trimmed.length > 0 ? trimmed : undefined;
									await save();
								}));
						},
					},
					{
						name: 'Model',
						desc: `Select a specific model to use. (Loaded from the models downloaded in ${server.name}.)`,
						render: (setting) => {
							setting.addDropdown(dropdown => {
								dropdown.addOption('', 'Auto (server chooses)');
								dropdown.setValue(settings.model || '');
								dropdown.onChange(async (value) => {
									settings.model = value === '' ? undefined : value;
									await save();
								});
								this.modelDropdown = dropdown;
							});
							setting.addButton(button => button
								.setButtonText('Refresh models')
								.setTooltip(`Load available models from ${server.name}`)
								.onClick(() => void this.loadAvailableModels()));
							void this.loadAvailableModels();
							return () => { this.modelDropdown = null; };
						},
					},
					{
						name: 'What personal preferences should be considered in responses?',
						desc: 'Customize the AI\'s personality and behavior. This system prompt will be used in all conversations.',
						aliases: ['system prompt'],
						render: (setting) => {
							setting.settingEl.addClass('local-llm-stacked-setting');
							setting.addTextArea(text => {
								text.setPlaceholder('e.g. "You are a helpful assistant. Please be concise and friendly. Consider that I prefer practical examples over theory."')
									.setValue(settings.systemPrompt)
									.onChange(async (value) => {
										settings.systemPrompt = value;
										await save();
									});
								text.inputEl.rows = 4;
								text.inputEl.addClass('local-llm-system-prompt-textarea');
							});
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Agent',
				items: [
					{
						name: 'Allow editing, deleting, and moving',
						desc: 'Off by default: the AI can only search and read your notes. The first time it tries to create, edit, move or delete a note, it asks whether to turn this on. When on, every change still opens a dialog and only happens if you click Allow. Deleted notes go to the trash.',
						render: (setting) => {
							setting.addToggle(toggle => toggle
								.setValue(settings.allowNoteChanges)
								.onChange(async (value) => {
									settings.allowNoteChanges = value;
									await save();
								}));
						},
					},
					{
						name: 'Max tool rounds',
						desc: 'How many rounds of searching and reading the AI may do for one question before it has to answer. Raise it for long research tasks. You can stop a long answer at any time with Stop. Long research also needs a model loaded with a large context in your local server.',
						render: (setting) => {
							setting.addDropdown(dropdown => {
								const choices = [...TOOL_ROUND_CHOICES];
								if (!choices.includes(settings.maxToolRounds)) choices.push(settings.maxToolRounds);
								for (const n of choices.sort((a, b) => (a || Infinity) - (b || Infinity))) {
									dropdown.addOption(String(n), n === NO_TOOL_ROUND_LIMIT ? 'No limit' : String(n));
								}
								dropdown.setValue(String(settings.maxToolRounds))
									.onChange(async (value) => {
										settings.maxToolRounds = Number(value);
										await save();
									});
							});
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Chat history',
				items: [
					{
						name: 'Save chats',
						desc: `Keep your chats so you can reopen them from the History button in the chat pane. They are stored in your vault's ${this.app.vault.configDir}/private-ai folder, not in your notes, so they are kept when the plugin is updated or reinstalled. The newest 100 are kept. To delete them all, use Delete all at the top of the History list.`,
						render: (setting) => {
							setting.addToggle(toggle => toggle
								.setValue(settings.saveChatHistory)
								.onChange(async (value) => {
									settings.saveChatHistory = value;
									await save();
								}));
						},
					},
					{
						name: 'Keep chats for',
						desc: 'Saved chats not used for this long are deleted. Also in the History list.',
						render: (setting) => {
							setting.addDropdown(dropdown => {
								for (const choice of CHAT_RETENTION_CHOICES) dropdown.addOption(String(choice.days), choice.label);
								dropdown.setValue(String(settings.chatRetentionDays ?? 0));
								dropdown.onChange(async (value) => {
									const removed = await this.plugin.setChatRetention(Number(value));
									if (removed > 0) new Notice(`Deleted ${removed} saved chat${removed === 1 ? '' : 's'} older than that.`);
								});
							});
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Prompt templates',
				items: [
					{
						name: 'Saved prompts',
						desc: `Type / in the chat box to pick one. ${templatesSummary}`,
						render: (setting) => {
							setting.addButton(button => button
								.setButtonText('Manage templates')
								.setCta()
								.onClick(() => this.plugin.openPromptTemplates(() => this.update())));
						},
					},
					{
						name: 'Templates folder',
						desc: 'Each template is a note in this vault folder: the note\'s name is what you type after /, and its text is the prompt. The AI doesn\'t search this folder.',
						render: (setting) => {
							setting.addText(text => text
								.setPlaceholder('Prompts')
								.setValue(settings.promptTemplatesFolder)
								.onChange(async (value) => {
									if (!isSafeTemplatesFolder(value)) {
										new Notice('Templates folder must stay inside the vault.');
										return;
									}
									settings.promptTemplatesFolder = value.trim();
									await save();
									if (this.templatesReload !== null) window.clearTimeout(this.templatesReload);
									this.templatesReload = window.setTimeout(() => void this.plugin.promptTemplates.load(), 500);
								}));
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Files the AI can\'t see',
				items: [
					{
						name: 'Excluded folders',
						desc: 'One folder per line. Supports vault-relative paths (e.g. clippings/_resources) or absolute vault paths.',
						render: (setting) => {
							setting.settingEl.addClass('local-llm-exclusion-setting');
							setting.addTextArea(text => {
								text.setPlaceholder('clippings/_resources\nattachments/generated')
									.setValue((settings.excludedFolders || []).join('\n'))
									.onChange(async (value) => {
										settings.excludedFolders = parseMultilineList(value);
										await save();
									});
								text.inputEl.rows = 4;
								text.inputEl.addClasses(['local-llm-exclusion-textarea', 'local-llm-exclusion-textarea-large']);
							});
						},
					},
					{
						name: 'Excluded file patterns',
						desc: 'One pattern per line. Examples: *.json, *.csv, *.png, Daily/*.tmp',
						render: (setting) => {
							setting.settingEl.addClass('local-llm-exclusion-setting');
							setting.addTextArea(text => {
								text.setPlaceholder('*.json\n*.csv\n*.png')
									.setValue((settings.excludedFilePatterns || []).join('\n'))
									.onChange(async (value) => {
										settings.excludedFilePatterns = parseMultilineList(value);
										await save();
									});
								text.inputEl.rows = 3;
								text.inputEl.addClasses(['local-llm-exclusion-textarea', 'local-llm-exclusion-textarea-compact']);
							});
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Images',
				items: [
					{
						name: 'Read and describe images',
						desc: 'Use a vision-capable model to read the text in your images and describe what they show in detail, once, so searches can find them. Results are cached in the plugin folder. Requires a vision model such as Gemma 4.',
						render: (setting) => {
							setting.addToggle(toggle => toggle
								.setValue(settings.enableImageTextExtraction)
								.onChange(async (value) => {
									settings.enableImageTextExtraction = value;
									await save();
								}));
						},
					},
					{
						name: 'Process images now',
						desc: imagesDesc(),
						render: (setting) => {
							setting.addButton(button => button
								.setButtonText('Process images')
								.setCta()
								.onClick(async () => {
									button.setButtonText('Processing...');
									button.setDisabled(true);
									try {
										await this.plugin.processImages(false);
									} finally {
										button.setButtonText('Process images');
										button.setDisabled(false);
										setting.setDesc(imagesDesc());
									}
								}));
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Support',
				items: [
					{
						name: 'Test connection',
						desc: `Check that ${server.name} answers at the endpoint above.`,
						render: (setting) => {
							setting.addButton(button => button
								.setButtonText('Test connection')
								.setCta()
								.onClick(async () => {
									button.setButtonText('Testing...');
									button.setDisabled(true);
									try {
										await this.testConnection();
									} finally {
										button.setButtonText('Test connection');
										button.setDisabled(false);
									}
								}));
						},
					},
					{
						name: 'Review prompt',
						desc: 'Show the review request now. It also appears on its own after you have used the chat for a while.',
						render: (setting) => {
							setting.addButton(button => button
								.setButtonText('Show review prompt')
								.onClick(() => {
									this.plugin.showReviewModal();
								}));
						},
					},
					{
						name: 'Enable developer logging',
						desc: 'Enable additional logging for debugging',
						render: (setting) => {
							setting.addToggle(toggle => toggle
								.setValue(settings.enableDeveloperLogging)
								.onChange(async (value) => {
									settings.enableDeveloperLogging = value;
									await save();
								}));
						},
					},
					{
						name: 'Report a problem',
						desc: `Private Local AI version ${manifest.version}`,
						render: (setting) => {
							setting.addButton(button => button
								.setButtonText('Report a problem')
								.onClick(() => {
									window.open('https://github.com/gabosgab/ObsidianPrivateAI/issues/new?template=bug_report.md', '_blank');
								}));
						},
					},
				],
			},
		];
	}

	/** Checks the configured server answers, and says so in a notice. */
	private async testConnection(): Promise<void> {
		const settings = this.plugin.settings;
		try {
			const { createLLMService } = await import('./services/LLMService');
			const llmService = createLLMService({
				apiEndpoint: settings.apiEndpoint,
				serverType: settings.serverType,
				apiKey: settings.apiKey,
				systemPrompt: settings.systemPrompt,
				model: settings.model
			});
			const validation = llmService.validateConfig();
			if (!validation.valid) {
				throw new Error(`Configuration errors:\n${validation.errors.join('\n')}`);
			}
			const result = await llmService.testConnection();
			if (!result.success) throw new Error(result.error || 'Unknown connection error');
			new Notice('Connection successful. Your LLM server is working.');
		} catch (error) {
			LoggingUtility.error('Connection test failed:', error);
			new Notice(`Connection failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Load the models the configured server has downloaded
	 */
	private async loadAvailableModels(): Promise<void> {
		const dropdown = this.modelDropdown;
		if (!dropdown) return;
		const savedModel = this.plugin.settings.model || '';

		try {
			dropdown.selectEl.disabled = true;
			dropdown.selectEl.empty();
			dropdown.selectEl.createEl('option', { value: '', text: 'Loading models...' });

			const { createLLMService } = await import('./services/LLMService');
			const llmService = createLLMService({
				apiEndpoint: this.plugin.settings.apiEndpoint,
				serverType: this.plugin.settings.serverType,
				apiKey: this.plugin.settings.apiKey
			});
			const models = await llmService.getAvailableModels();

			dropdown.selectEl.empty();
			dropdown.addOption('', 'Auto (server chooses)');
			if (models.length > 0) {
				for (const model of models) {
					if (!model.toLowerCase().includes('embed')) dropdown.addOption(model, model);
				}
			} else {
				dropdown.addOption('', 'No models available');
			}
			dropdown.setValue(savedModel && models.includes(savedModel) ? savedModel : '');
			dropdown.selectEl.disabled = false;
		} catch (error) {
			LoggingUtility.error('Failed to load available models:', error);
			dropdown.selectEl.empty();
			dropdown.addOption('', 'Auto (server chooses)');
			dropdown.addOption('', 'Failed to load models');
			dropdown.setValue(savedModel);
			dropdown.selectEl.disabled = false;
			const name = serverProfile(this.plugin.settings.serverType).name;
			new Notice(`Failed to load models from ${name}. Please check your API endpoint and ensure ${name} is running.`);
		}
	}
}

function parseMultilineList(value: string): string[] {
	return value
		.split('\n')
		.map(line => line.trim())
		.filter(line => line.length > 0);
}
