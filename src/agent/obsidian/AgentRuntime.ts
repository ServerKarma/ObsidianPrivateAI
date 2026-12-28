import { App, TFile } from 'obsidian';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { ObsidianVaultAdapter } from './ObsidianVaultAdapter';
import { ImageProcessResult, ImageTextCache, ImageTextSource } from './ImageTextCache';
import { PdfTextCache } from './PdfTextCache';
import { VaultSearch } from '../search/VaultSearch';
import { createVaultTools, describeWorkspace, VaultToolDefinition } from '../tools/vaultTools';
import { createChatTools, PastChatSource } from '../tools/chatTools';
import { askToEnableChanges, createModalConfirm } from './ConfirmChangeModal';
import { createVaultMcpServer } from '../mcp/vaultMcpServer';
import { connectInProcess } from '../mcp/inProcessClient';
import { loadMcpTools } from '../pi/mcpTools';
import { isImage, isPdf, vaultPathOrNull } from '../vault/VaultPort';

export interface AgentRuntimeSettings {
	excludedFolders: string[];
	excludedFilePatterns: string[];
	allowNoteChanges: boolean;
}

export interface AgentRuntimeOptions {
	app: App;
	version: string;
	/** Plugin folder, for the image text cache. */
	pluginDir: string;
	settings: () => AgentRuntimeSettings;
	/** Turns the "allow note changes" setting on and saves it, after the user said yes. */
	enableNoteChanges: () => Promise<void>;
	/** The user's saved chats, for the read-only search_chats and read_chat tools. */
	pastChats?: PastChatSource;
	log?: (message: string, error?: unknown) => void;
}

/**
 * Owns the agent's plumbing inside the plugin: vault adapter, BM25/grep
 * search, the vault tools, the built-in MCP server and the image text cache.
 * The MCP server is in-process only: it has no network listener, and nothing
 * outside Obsidian can reach the vault tools.
 */
export class AgentRuntime {
	readonly vault: ObsidianVaultAdapter;
	readonly search: VaultSearch;
	readonly imageCache: ImageTextCache;
	readonly pdfCache: PdfTextCache;
	readonly tools: VaultToolDefinition[];
	private client: Client | null = null;

	constructor(private readonly options: AgentRuntimeOptions) {
		const { app, pluginDir, settings } = options;
		this.vault = new ObsidianVaultAdapter(app);
		this.imageCache = new ImageTextCache(app, `${pluginDir}/image-text-cache.json`);
		this.pdfCache = new PdfTextCache(app, `${pluginDir}/pdf-text-cache.json`);
		this.search = new VaultSearch(this.vault, () => settings(), this.imageCache,
			() => new Promise<void>((resolve) => window.setTimeout(resolve, 0)), this.pdfCache);
		// Every create/edit/move/delete asks the user in Obsidian first.
		this.tools = [
			...createVaultTools({ vault: this.vault, search: this.search, confirm: createModalConfirm(app, () => 'Private Local AI') }),
			...(options.pastChats ? createChatTools(options.pastChats) : []),
		];
	}

	async init(): Promise<void> {
		await this.imageCache.load();
		await this.pdfCache.load();
	}

	/** A new MCP server instance over the shared vault tools. */
	createMcpServer(): McpServer {
		return createVaultMcpServer(this.tools, {
			version: this.options.version,
			allowWrites: () => this.options.settings().allowNoteChanges,
			requestWrites: (tool) => this.askToEnableChanges(tool.title),
		});
	}

	private enabling: Promise<boolean> | null = null;

	/** One question at a time: tool calls that arrive while it is open share the answer. */
	private askToEnableChanges(wants: string): Promise<boolean> {
		if (!this.enabling) {
			this.enabling = askToEnableChanges(this.options.app, 'Private Local AI', wants)
				.then(async (yes) => {
					if (yes) await this.options.enableNoteChanges();
					return yes;
				})
				.finally(() => {
					this.enabling = null;
				});
		}
		return this.enabling;
	}

	private async getClient(): Promise<Client> {
		if (!this.client) this.client = await connectInProcess(this.createMcpServer());
		return this.client;
	}

	/** The MCP server's tools as Pi agent tools (re-listed per run so setting changes apply). */
	async loadAgentTools(): Promise<AgentTool[]> {
		return loadMcpTools(await this.getClient());
	}

	/** The per-turn workspace note: which note is active and which are open (paths only). */
	workspaceContext(): string {
		return `[Obsidian workspace]\n${describeWorkspace(this.vault, this.search)}`;
	}

	/** Brings search up to date; the first run also reads the text of every PDF not read before. */
	async warmIndex(): Promise<void> {
		const pdfs = this.options.app.vault.getFiles().filter((f) => isPdf(f) && vaultPathOrNull(f.path) === f.path && this.search.isVisible(f.path));
		this.pdfCache.prune(new Set(pdfs.map((f) => f.path)));
		await this.search.refresh();
	}

	private visibleImages(): TFile[] {
		const images = this.options.app.vault.getFiles().filter((f) => isImage(f) && vaultPathOrNull(f.path) === f.path && this.search.isVisible(f.path));
		this.imageCache.prune(new Set(images.map((f) => f.path)));
		return images;
	}

	pendingImages(retryEmpty = false): TFile[] {
		return this.imageCache.pending(this.visibleImages(), retryEmpty);
	}

	async processImages(
		source: ImageTextSource,
		onProgress?: (done: number, total: number, path: string) => void,
		signal?: AbortSignal,
		/** Also re-read images where no text was found last time. */
		retryEmpty = false,
	): Promise<ImageProcessResult> {
		const result = await this.imageCache.process(this.visibleImages(), source, onProgress, signal, retryEmpty);
		await this.search.refresh();
		return result;
	}

	async shutdown(): Promise<void> {
		await this.client?.close();
		this.client = null;
		await this.imageCache.save().catch(() => undefined);
		await this.pdfCache.save().catch(() => undefined);
	}
}
