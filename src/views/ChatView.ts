import { ItemView, WorkspaceLeaf, MarkdownRenderer, Notice, TFile, Keymap, setIcon } from 'obsidian';
import { internalLinkFromEvent, linkTextOf, openNoteLink } from './noteLinks';
import { PromptTemplatePicker } from './PromptTemplatePicker';
import { LLMService, createLLMService, ServerStatus } from '../services/LLMService';
import { setupInstructions, welcomeNoModelsMessage } from '../services/modelGuidance';
import { remoteServerWarning } from '../services/serverLocation';
import type { ServerType } from '../services/localServers';
import { PiChatAgent, ChatAgentEvent, ContextStatus } from '../agent/pi/PiChatAgent';
import { isCompacted } from '../agent/pi/compaction';
import { contextWarning } from './contextWarning';
import { describeToolCall, summarizeToolResult } from '../agent/pi/toolActivity';
import { LoggingUtility } from '../utils/LoggingUtility';
import LocalLLMPlugin from '../main';
import { CHAT_RETENTION_CHOICES, ChatSummary, SavedChat, SavedChatMessage, chatTitle, newChatId } from '../services/ChatHistory';
import { generateChatTitle } from '../services/chatTitles';
import { isNearBottom, SCROLL_UP_KEYS } from './scrollFollow';
import { StreamRenderPacer } from './streamRender';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { vaultPathOrNull, withMarkdownExtension } from '../agent/vault/VaultPort';

export const CHAT_VIEW_TYPE = 'local-llm-chat-view';

interface ChatMessage {
	id: string;
	role: 'user' | 'assistant';
	content: string;
	timestamp: Date;
	isStreaming?: boolean;
	/** Notes the agent read while answering. */
	usedNotes?: UsedNote[];
	thinkingBlocks?: string[];
}

interface UsedNote {
	title: string;
	path: string;
}

interface StreamingThinkingState {
	inThinkBlock: boolean;
	buffer: string;
	blocks: string[];
	rawTranscript: string;
}

interface ThinkingViewState {
	expanded: boolean;
	stickToBottom: boolean;
}

interface ThinkingPanelElements {
	statusEl: HTMLElement;
	metaEl: HTMLElement;
	toggleButton: HTMLButtonElement;
	previewEl: HTMLElement;
}

interface LLMConfig {
	apiEndpoint: string;
	serverType?: ServerType;
	systemPrompt?: string;
	model?: string;
	apiKey?: string;
}

interface ObsidianApp {
	setting?: {
		open: () => void;
		openTabById: (tabId: string) => void;
	};
}

/** How many saved chats are kept; older ones are deleted. */
const MAX_SAVED_CHATS = 100;

/** The hint in the empty message box. A working server gets no greeting message in the chat itself. */
const INPUT_PLACEHOLDER = `Where should we start?`;
/** Hint in the message box once the conversation has started. */
const FOLLOW_UP_PLACEHOLDER = `Ask Private Local AI`;

export class ChatView extends ItemView {
	private messages: ChatMessage[] = [];
	private messageContainer: HTMLElement;
	private inputContainer: HTMLElement;
	private inputElement: HTMLTextAreaElement;
	private templatePicker: PromptTemplatePicker;
	private sendButton: HTMLButtonElement;
	private stopButton: HTMLButtonElement;
	private llmService: LLMService;
	private chatAgent: PiChatAgent;
	private isStreaming: boolean = false;
	private currentAbortController: AbortController | null = null;
	private plugin: LocalLLMPlugin;
	private streamingThinkingState = new Map<string, StreamingThinkingState>();
	private thinkingViewState = new Map<string, ThinkingViewState>();
	/** Draws each streaming message at a steady pace instead of once per token. */
	private streamingPacers = new Map<string, StreamRenderPacer>();
	/** The thinking lines last drawn in each thinking panel, so a draw only adds what changed. */
	private drawnThinkingLines = new WeakMap<HTMLElement, string[]>();
	/** The saved chat this conversation is written to; null until the first answer. */
	private chatId: string | null = null;
	private chatCreatedAt: string | null = null;
	/** The short title the local model wrote for this chat, once it has. */
	private generatedTitle: string | null = null;
	/** The chat a title was last asked for, so the model is asked once per chat (and not again after a failure). */
	private titledChatId: string | null = null;
	private historyPanel: HTMLElement;
	/**
	 * Whether the chat follows new output. True while the view sits at (or near) the bottom;
	 * scrolling up turns it off so a streaming answer no longer pulls the view down, and
	 * scrolling back to the bottom turns it on again.
	 */
	private followOutput = true;
	/** Resolves when the last save finished. For tests. */
	historySaved: Promise<void> = Promise.resolve();

	constructor(leaf: WorkspaceLeaf, plugin: LocalLLMPlugin) {
		super(leaf);
		this.plugin = plugin;
		// The Pi agent; it reaches the vault through the plugin's built-in MCP server.
		this.chatAgent = plugin.createChatAgent();
		// Initialize with plugin settings
		this.updateLLMServiceFromSettings();
	}

	getViewType(): string {
		return CHAT_VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Private Local AI';
	}

	getIcon(): string {
		return 'sparkles';
	}

	async onOpen() {
		const container = this.containerEl.children[1];
		container.empty();
		container.addClass('local-llm-full-height');

		// Header: chat controls only (the pane's tab already names the view)
		const header = container.createDiv({ cls: 'local-llm-chat-header' });

		// Create button container for header buttons
		const headerButtons = header.createDiv({ cls: 'local-llm-header-buttons' });

		// Create settings button
		const settingsButton = headerButtons.createEl('button', {
			cls: 'local-llm-settings-button',
			attr: { 'aria-label': 'Open plugin settings', 'type': 'button' }
		});
		setIcon(settingsButton, 'menu');

		settingsButton.addEventListener('click', () => {
			// Open the settings panel and navigate to Private Local AI plugin settings
			const settingTab = (this.app as unknown as ObsidianApp).setting;
			if (settingTab) {
				settingTab.open();
				settingTab.openTabById('private-ai');
			}
		});

		const historyButton = headerButtons.createEl('button', {
			cls: 'local-llm-history-button',
			attr: { 'aria-label': 'Show saved chats', 'type': 'button' }
		});
		setIcon(historyButton, 'messages-square');
		historyButton.addEventListener('click', () => void this.toggleHistory());

		// New chat sits on the right
		const newChatButton = headerButtons.createEl('button', {
			cls: 'local-llm-new-chat-button',
			attr: { 'aria-label': 'New chat', 'type': 'button' }
		});
		setIcon(newChatButton, 'square-pen');
		newChatButton.addEventListener('click', () => void this.startNewChat());

		// Shown while the server is not on this computer or the local network
		this.serverNotice = container.createDiv({ cls: 'local-llm-remote-server-notice local-llm-hidden', attr: { role: 'status' } });
		this.refreshServerNotice();

		// Shown when the model's context is small or this chat nears it (answers may go off track)
		this.contextNotice = container.createDiv({ cls: 'local-llm-context-notice local-llm-hidden', attr: { role: 'status' } });
		this.refreshContextNotice();

		// Create main chat container with flexbox layout
		const chatContainer = container.createDiv({ cls: 'local-llm-chat-container' });

		// Create message container (scrollable area)
		this.messageContainer = chatContainer.createDiv({
			cls: 'local-llm-messages'
		});
		this.followOutput = true;
		this.registerDomEvent(this.messageContainer, 'scroll', () => {
			this.followOutput = isNearBottom(this.messageContainer);
		});
		// Stop following as soon as the reader scrolls up, before the scroll event lands, so a
		// render arriving in between does not pull the view back down.
		this.registerDomEvent(this.messageContainer, 'wheel', (event: WheelEvent) => {
			if (event.deltaY < 0) this.followOutput = false;
		}, { passive: true });
		this.registerDomEvent(this.messageContainer, 'keydown', (event: KeyboardEvent) => {
			if (SCROLL_UP_KEYS.has(event.key)) this.followOutput = false;
		});
		// Note links in answers ([[wikilinks]] and [text](note.md)) open the note, as they do in a
		// note. Obsidian only wires that up in its own views, so the chat handles the click itself.
		this.registerDomEvent(this.messageContainer, 'click', (event: MouseEvent) => this.onNoteLinkClick(event));
		this.registerDomEvent(this.messageContainer, 'auxclick', (event: MouseEvent) => {
			if (event.button === 1) this.onNoteLinkClick(event);
		});

		// Saved chats, shown in place of the messages when History is open
		this.historyPanel = chatContainer.createDiv({
			cls: 'local-llm-history local-llm-history-hidden'
		});

		// Create input container (fixed at bottom)
		this.inputContainer = chatContainer.createDiv({
			cls: 'local-llm-input-container'
		});

		// Create input element
		this.inputElement = this.inputContainer.createEl('textarea', {
			attr: { placeholder: INPUT_PLACEHOLDER },
			cls: 'local-llm-input'
		});

		// Create send button
		this.sendButton = this.inputContainer.createEl('button', {
			cls: 'local-llm-send-button',
			attr: { 'aria-label': 'Send', 'type': 'button' }
		});
		setIcon(this.sendButton, 'send');

		// Create stop button
		this.stopButton = this.inputContainer.createEl('button', {
			cls: 'local-llm-stop-button',
			attr: { 'aria-label': 'Stop', 'type': 'button' }
		});
		setIcon(this.stopButton, 'square');

		// The "/" template menu goes first so Enter picks a template instead of sending.
		this.templatePicker = new PromptTemplatePicker(this.inputElement, this.inputContainer, () => this.plugin.promptTemplates?.list,
			() => this.plugin.openPromptTemplates(() => this.inputElement.focus()));

		// Grow the box with what is typed or pasted, up to the CSS max-height (issue #80)
		this.inputElement.addEventListener('input', () => this.resizeInput());

		// Add event listeners
		this.inputElement.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault();
				void this.sendMessage();
			}
		});

		this.sendButton.addEventListener('click', () => {
			void this.sendMessage();
		});

		this.stopButton.addEventListener('click', () => {
			this.stopStreaming();
		});

		// Obsidian waits for onOpen while it loads the workspace, so the server check must not
		// be awaited here: a slow or hung server would hold up the whole app.
		await this.showWelcome();
	}

	/** A wider or narrower pane rewraps the text, so refit the input. */
	onResize(): void {
		this.resizeInput();
	}

	async onClose() {
		// Cleanup if needed
	}

	// Method to update LLM service from plugin settings
	updateLLMServiceFromSettings() {
		const settings = this.plugin.settings;
		LoggingUtility.log('Updating LLM service with settings:', settings);
		this.llmService = createLLMService({
			apiEndpoint: settings.apiEndpoint,
			serverType: settings.serverType,
			systemPrompt: settings.systemPrompt,
			model: settings.model,
			apiKey: settings.apiKey
		});
	}

	updateLLMService(config: LLMConfig) {
		LoggingUtility.log('Updating LLM service with config:', config);
		this.llmService = createLLMService({
			apiEndpoint: config.apiEndpoint,
			serverType: config.serverType ?? this.plugin.settings.serverType,
			systemPrompt: config.systemPrompt,
			model: config.model,
			apiKey: config.apiKey
		});
	}

	private async sendMessage() {
		const content = this.inputElement.value.trim();
		if (!content) return;
		if (this.historyOpen) this.hideHistory();

		// If already streaming, queue this message or handle it differently
		if (this.isStreaming) {
			LoggingUtility.log('Already streaming, but allowing new message to be sent');
			// We'll allow sending multiple messages, but we need to handle this properly
		}

		// Update LLM service with current settings before sending
		this.updateLLMServiceFromSettings();

		// Add user message
		const userMessage: ChatMessage = {
			id: Date.now().toString(),
			role: 'user',
			content: content,
			timestamp: new Date()
		};

		await this.addMessage(userMessage);
		this.clearInput();

		// Create abort controller for this request
		this.currentAbortController = new AbortController();

		// Keep input enabled but disable send button while streaming
		this.setSendButtonEnabled(false);
		this.showStopButton(true);
		this.isStreaming = true;

		// The agent always has the vault tools. It is told which note is active and which are open,
		// and decides itself whether the question is about that note or the rest of the vault.
		let workspace: string | undefined;
		try {
			workspace = this.plugin.agentRuntime?.workspaceContext();
		} catch (contextError) {
			LoggingUtility.error('Error reading the open notes:', contextError);
		}

		const assistantMessage: ChatMessage = {
			id: 'streaming-' + Date.now(),
			role: 'assistant',
			content: '',
			timestamp: new Date(),
			isStreaming: true
		};
		await this.addMessage(assistantMessage);

		// Agent events are applied to the message as they arrive, in order; drawing it is paced
		// so a long answer never queues up minutes of rendering behind the model.
		const pacer = new StreamRenderPacer(() => this.drawStreamingMessage(assistantMessage.id));
		this.streamingPacers.set(assistantMessage.id, pacer);
		const push = (chunk: string) => {
			try {
				if (this.applyStreamingChunk(assistantMessage.id, chunk)) pacer.request();
			} catch (renderError) {
				LoggingUtility.error('Error rendering streamed chunk:', renderError);
			}
		};
		let inThinking = false;
		const openThinking = () => {
			if (!inThinking) {
				push('<think>');
				inThinking = true;
			}
		};
		const closeThinking = () => {
			if (inThinking) {
				push('</think>');
				inThinking = false;
			}
		};
		const notesRead = new Map<string, UsedNote>();
		const onEvent = (event: ChatAgentEvent) => {
			// A rendering problem must never break the agent run.
			try {
				switch (event.type) {
					case 'thinking':
						openThinking();
						push(event.delta);
						break;
					case 'tool_start':
						// Tool activity shows in the collapsible thinking panel, not in the answer.
						openThinking();
						push(`\n🔧 ${describeToolCall(event.name, event.args)}\n`);
						if (event.name === 'read_note') this.trackReadNote(event.args, notesRead);
						break;
					case 'tool_end':
						openThinking();
						push(`${event.isError ? '⚠️' : '↳'} ${summarizeToolResult(event.name, event.resultText, event.isError)}\n`);
						break;
					case 'text':
						closeThinking();
						push(event.delta);
						break;
					case 'compaction':
						openThinking();
						push(event.phase === 'start'
							? '\n🗜️ Summarizing older messages to make room in the model\'s context\n'
							: event.phase === 'done'
								? '↳ Older messages summarized\n'
								: '⚠️ Could not summarize older messages; the oldest will be left out if the chat gets too long\n');
						this.compactionFailed = event.phase === 'failed';
						if (event.phase === 'done') this.contextStatus = this.contextStatus ? { ...this.contextStatus, compacted: true } : null;
						this.refreshContextNotice();
						break;
					case 'context':
						this.contextStatus = event.status;
						this.refreshContextNotice();
						break;
				}
			} catch (renderError) {
				LoggingUtility.error('Error rendering agent event:', renderError);
			}
		};

		const finish = () => {
			this.isStreaming = false;
			this.setSendButtonEnabled(true);
			this.showStopButton(false);
			this.currentAbortController = null;
		};

		try {
			await this.chatAgent.send(content, onEvent, this.currentAbortController.signal, { context: workspace });
			closeThinking();
			await this.stopStreamingRender(assistantMessage.id);
			assistantMessage.usedNotes = notesRead.size > 0 ? [...notesRead.values()] : undefined;
			await this.finalizeStreamingMessage(assistantMessage.id);
			finish();
			this.saveChat();
			this.nameChat();
			if (typeof this.plugin.recordSuccessfulChat === 'function') {
				void this.plugin.recordSuccessfulChat();
			}
		} catch (error) {
			closeThinking();
			await this.stopStreamingRender(assistantMessage.id);
			finish();
			if (error instanceof Error && error.name === 'AbortError') {
				const streamingMessage = this.messages.find(m => m.isStreaming);
				if (streamingMessage) {
					streamingMessage.isStreaming = false;
					await this.finalizeStreamingMessage(streamingMessage.id);
				}
				this.saveChat();
			} else {
				this.handleStreamingError(assistantMessage.id, error instanceof Error ? error : new Error(String(error)));
			}
		}
	}

	private trackReadNote(args: unknown, notesRead: Map<string, UsedNote>): void {
		// The path comes straight from the model, before the tool has checked it. Obsidian resolves a
		// "file:" path to any file on disk (on Windows a "file:" path to a network share even reaches
		// out over the network), so only ever look up a checked vault path here.
		const path = vaultPathOrNull((args as { path?: unknown } | undefined)?.path);
		if (!path) return;
		for (const candidate of [path, withMarkdownExtension(path)]) {
			const file = this.app.vault.getFileByPath(candidate);
			if (file instanceof TFile) {
				notesRead.set(file.path, { title: file.basename, path: file.path });
				return;
			}
		}
	}

	/**
	 * Fit the input's height to its text, between the CSS min-height and max-height. Past the
	 * max height the box stops growing and scrolls instead.
	 */
	private resizeInput(): void {
		const el = this.inputElement;
		if (!el) return;
		// Measure at natural height, then set the height through a CSS variable (styles.css).
		el.addClass('local-llm-input-measuring');
		const style = getComputedStyle(el);
		const borders = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);
		const maxHeight = parseFloat(style.maxHeight);
		const wanted = el.scrollHeight + borders;
		el.removeClass('local-llm-input-measuring');
		const capped = Number.isFinite(maxHeight) && wanted > maxHeight;
		el.setCssProps({ '--local-llm-input-height': `${capped ? maxHeight : wanted}px` });
		el.toggleClass('local-llm-input-capped', capped);
	}

	/** Empty the input and shrink it back to one line. */
	private clearInput(): void {
		this.inputElement.value = '';
		this.resizeInput();
	}

	private setInputEnabled(enabled: boolean) {
		this.inputElement.disabled = !enabled;
		this.sendButton.disabled = !enabled;

		if (enabled) {
			this.inputElement.focus();
		}
	}

	private setSendButtonEnabled(enabled: boolean) {
		this.sendButton.disabled = !enabled;

		if (enabled) {
			this.inputElement.focus();
		}
	}

	private showStopButton(show: boolean) {
		if (show) {
			this.stopButton.removeClass('local-llm-stop-button-hidden');
			this.stopButton.addClass('local-llm-stop-button-visible');
			this.sendButton.removeClass('local-llm-send-button-visible');
			this.sendButton.addClass('local-llm-send-button-hidden');
		} else {
			this.stopButton.removeClass('local-llm-stop-button-visible');
			this.stopButton.addClass('local-llm-stop-button-hidden');
			this.sendButton.removeClass('local-llm-send-button-hidden');
			this.sendButton.addClass('local-llm-send-button-visible');
		}
	}

	/** Adds a streamed piece to the message. Returns whether anything changed that needs drawing. */
	private applyStreamingChunk(messageId: string, chunk: string): boolean {
		const message = this.messages.find(m => m.id === messageId);
		if (!message || !message.isStreaming) {
			return false;
		}

		const state = this.getOrCreateStreamingThinkingState(messageId);
		const normalizedChunk = this.normalizeStreamingChunk(state, chunk);
		if (!normalizedChunk) {
			return false;
		}

		const assistantDelta = this.extractAssistantContentFromChunk(state, normalizedChunk);
		if (assistantDelta.length > 0) {
			message.content += assistantDelta;
		}
		message.thinkingBlocks = state.blocks.length > 0 ? [...state.blocks] : undefined;
		return true;
	}

	/** Draws the message as it stands now, in place, without rebuilding the message shell. */
	private async drawStreamingMessage(messageId: string): Promise<void> {
		const message = this.messages.find(m => m.id === messageId);
		if (!message || !message.isStreaming) return;
		const messageElement = this.messageContainer.querySelector(`[data-message-id="${messageId}"]`);
		const contentEl = messageElement?.querySelector<HTMLElement>('.local-llm-message-content');
		if (!contentEl) return;
		await this.renderAssistantMessageContent(contentEl, message);
		this.scrollToBottomIfFollowing();
	}

	/** Stops drawing a streaming message; resolves once a draw in progress has finished. */
	private async stopStreamingRender(messageId: string): Promise<void> {
		const pacer = this.streamingPacers.get(messageId);
		this.streamingPacers.delete(messageId);
		await pacer?.stop();
	}

	private async finalizeStreamingMessage(messageId: string) {
		const message = this.messages.find(m => m.id === messageId);
		if (message) {
			this.flushStreamingThinkingState(message);
			message.isStreaming = false;
			const viewState = this.getOrCreateThinkingViewState(message);
			viewState.expanded = false;
			// Re-render with markdown, swapping the new element in where the old one was
			await this.rerenderMessage(message);
		}
	}

	private getOrCreateStreamingThinkingState(messageId: string): StreamingThinkingState {
		const existing = this.streamingThinkingState.get(messageId);
		if (existing) {
			return existing;
		}

		const created: StreamingThinkingState = {
			inThinkBlock: false,
			buffer: '',
			blocks: [],
			rawTranscript: ''
		};
		this.streamingThinkingState.set(messageId, created);
		return created;
	}

	/**
	 * Some providers send cumulative chunks instead of deltas.
	 * Normalize to true delta text so we don't duplicate thinking/output.
	 */
	private normalizeStreamingChunk(state: StreamingThinkingState, chunk: string): string {
		if (!chunk) {
			return '';
		}

		if (state.rawTranscript && chunk.length > state.rawTranscript.length && chunk.startsWith(state.rawTranscript)) {
			const delta = chunk.slice(state.rawTranscript.length);
			state.rawTranscript = chunk;
			return delta;
		}

		state.rawTranscript += chunk;
		return chunk;
	}

	private extractAssistantContentFromChunk(state: StreamingThinkingState, chunk: string): string {
		if (!chunk) {
			return '';
		}

		const openTag = '<think>';
		const closeTag = '</think>';
		const assistantParts: string[] = [];
		let input = state.buffer + chunk;
		state.buffer = '';

		while (input.length > 0) {
			if (!state.inThinkBlock) {
				const openIndex = input.toLowerCase().indexOf(openTag);
				if (openIndex === -1) {
					const carry = this.getTrailingTagPrefix(input, openTag);
					const safeLength = input.length - carry.length;
					if (safeLength > 0) {
						assistantParts.push(input.slice(0, safeLength));
					}
					state.buffer = carry;
					break;
				}

				if (openIndex > 0) {
					assistantParts.push(input.slice(0, openIndex));
				}

				state.inThinkBlock = true;
				state.blocks.push('');
				input = input.slice(openIndex + openTag.length);
				continue;
			}

			const closeIndex = input.toLowerCase().indexOf(closeTag);
			if (closeIndex === -1) {
				const carry = this.getTrailingTagPrefix(input, closeTag);
				const safeLength = input.length - carry.length;
				if (safeLength > 0) {
					this.appendToThinkingBlock(state, input.slice(0, safeLength));
				}
				state.buffer = carry;
				break;
			}

			if (closeIndex > 0) {
				this.appendToThinkingBlock(state, input.slice(0, closeIndex));
			}

			state.inThinkBlock = false;
			input = input.slice(closeIndex + closeTag.length);
		}

		return assistantParts.join('');
	}

	private flushStreamingThinkingState(message: ChatMessage): void {
		const state = this.streamingThinkingState.get(message.id);
		if (!state) {
			return;
		}

		if (state.buffer.length > 0) {
			if (state.inThinkBlock) {
				this.appendToThinkingBlock(state, state.buffer);
			} else {
				message.content += state.buffer;
			}
		}

		state.buffer = '';
		state.inThinkBlock = false;
		message.thinkingBlocks = state.blocks.length > 0 ? [...state.blocks] : undefined;
		this.streamingThinkingState.delete(message.id);
	}

	private appendToThinkingBlock(state: StreamingThinkingState, value: string): void {
		if (!value) {
			return;
		}

		if (state.blocks.length === 0) {
			state.blocks.push(value);
			return;
		}

		const lastIndex = state.blocks.length - 1;
		state.blocks[lastIndex] = `${state.blocks[lastIndex]}${value}`;
	}

	private getTrailingTagPrefix(value: string, tag: string): string {
		const maxLength = Math.min(value.length, tag.length - 1);
		const valueLower = value.toLowerCase();
		const tagLower = tag.toLowerCase();

		for (let prefixLength = maxLength; prefixLength > 0; prefixLength--) {
			if (valueLower.endsWith(tagLower.slice(0, prefixLength))) {
				return value.slice(value.length - prefixLength);
			}
		}

		return '';
	}

	private onNoteLinkClick(event: MouseEvent): void {
		const link = internalLinkFromEvent(event);
		if (!link) return;
		event.preventDefault();
		event.stopPropagation();
		const linkText = linkTextOf(link);
		if (!linkText) return;
		void (async () => {
			if (!await openNoteLink(this.app, linkText, Keymap.isModEvent(event))) {
				new Notice(`Couldn't find the note "${linkText}".`);
			}
		})();
	}

	private async renderAssistantMessageContent(contentEl: HTMLElement, message: ChatMessage): Promise<void> {
		await this.renderAssistantResponse(contentEl, message);
		await this.renderThinkingSection(contentEl, message);
		contentEl.addClass('local-llm-selectable-content');
	}

	private async renderAssistantResponse(contentEl: HTMLElement, message: ChatMessage): Promise<void> {
		let responseEl = contentEl.querySelector<HTMLElement>('.local-llm-assistant-response');
		if (!responseEl) {
			responseEl = contentEl.createDiv({
				cls: 'local-llm-assistant-response'
			});
		}

		responseEl.empty();
		await MarkdownRenderer.render(
			this.app,
			message.content,
			responseEl,
			'',
			this
		);

		if (message.isStreaming) {
			responseEl.createSpan({
				cls: 'streaming-cursor',
				text: '▋'
			});
		}

		const thinkingContainer = contentEl.querySelector<HTMLElement>('.local-llm-thinking-container');
		if (thinkingContainer && responseEl.nextSibling !== thinkingContainer) {
			contentEl.insertBefore(responseEl, thinkingContainer);
		}
	}

	private getOrCreateThinkingViewState(message: ChatMessage): ThinkingViewState {
		const existing = this.thinkingViewState.get(message.id);
		if (existing) {
			return existing;
		}

		const created: ThinkingViewState = {
			expanded: !!message.isStreaming,
			stickToBottom: true
		};
		this.thinkingViewState.set(message.id, created);
		return created;
	}

	private isThinkingPreviewNearBottom(previewEl: HTMLElement): boolean {
		return isNearBottom(previewEl);
	}

	private getOrCreateThinkingPanelElements(contentEl: HTMLElement, messageId: string): ThinkingPanelElements {
		let containerEl = contentEl.querySelector<HTMLElement>('.local-llm-thinking-container');
		if (!containerEl) {
			containerEl = contentEl.createDiv({
				cls: 'local-llm-thinking-container'
			});
		}

		let summaryRow = containerEl.querySelector<HTMLElement>('.local-llm-thinking-summary');
		if (!summaryRow) {
			summaryRow = containerEl.createDiv({
				cls: 'local-llm-thinking-summary'
			});
		}

		let statusEl = summaryRow.querySelector<HTMLElement>('.local-llm-thinking-status');
		if (!statusEl) {
			statusEl = summaryRow.createSpan({
				cls: 'local-llm-thinking-status'
			});
		}

		let summaryControls = summaryRow.querySelector<HTMLElement>('.local-llm-thinking-controls');
		if (!summaryControls) {
			summaryControls = summaryRow.createDiv({
				cls: 'local-llm-thinking-controls'
			});
		}

		let metaEl = summaryControls.querySelector<HTMLElement>('.local-llm-thinking-meta');
		if (!metaEl) {
			metaEl = summaryControls.createSpan({
				cls: 'local-llm-thinking-meta'
			});
		}

		let toggleButton = summaryControls.querySelector<HTMLButtonElement>('.local-llm-thinking-toggle');
		if (!toggleButton) {
			toggleButton = summaryControls.createEl('button', {
				cls: 'local-llm-thinking-toggle',
				attr: { type: 'button' }
			});
		}

		let previewEl = containerEl.querySelector<HTMLElement>('.local-llm-thinking-preview-markdown');
		if (!previewEl) {
			previewEl = containerEl.createDiv({
				cls: 'local-llm-thinking-preview-markdown'
			});
		}

		if (toggleButton.dataset.boundMessageId !== messageId) {
			toggleButton.dataset.boundMessageId = messageId;
			toggleButton.addEventListener('click', (event) => {
				event.preventDefault();
				event.stopPropagation();
				this.handleThinkingPanelToggle(messageId);
			});
		}

		if (previewEl.dataset.scrollBound !== 'true') {
			previewEl.dataset.scrollBound = 'true';
			previewEl.addEventListener('scroll', () => {
				const message = this.messages.find(m => m.id === messageId);
				if (!message) {
					return;
				}

				const state = this.getOrCreateThinkingViewState(message);
				state.stickToBottom = this.isThinkingPreviewNearBottom(previewEl);
			});
		}

		return {
			statusEl,
			metaEl,
			toggleButton,
			previewEl
		};
	}

	private setThinkingPanelExpanded(elements: ThinkingPanelElements, expanded: boolean): void {
		elements.toggleButton.textContent = expanded ? 'Hide' : 'Show';
		if (expanded) {
			elements.previewEl.removeClass('local-llm-thinking-preview-hidden');
		} else {
			elements.previewEl.addClass('local-llm-thinking-preview-hidden');
		}
	}

	private handleThinkingPanelToggle(messageId: string): void {
		const message = this.messages.find(m => m.id === messageId);
		if (!message) {
			return;
		}

		const state = this.getOrCreateThinkingViewState(message);
		state.expanded = !state.expanded;

		const messageElement = this.messageContainer.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
		const contentEl = messageElement?.querySelector<HTMLElement>('.local-llm-message-content');
		if (!contentEl) {
			return;
		}

		const panel = this.getOrCreateThinkingPanelElements(contentEl, messageId);
		this.setThinkingPanelExpanded(panel, state.expanded);

		if (state.expanded && state.stickToBottom) {
			panel.previewEl.scrollTop = panel.previewEl.scrollHeight;
		}
	}

	private async renderThinkingSection(contentEl: HTMLElement, message: ChatMessage): Promise<void> {
		const blocks = message.thinkingBlocks || [];
		const streamState = this.streamingThinkingState.get(message.id);
		const isThinkingActive = !!message.isStreaming && !!streamState?.inThinkBlock;
		if (blocks.length === 0 && !isThinkingActive) {
			const existingContainer = contentEl.querySelector<HTMLElement>('.local-llm-thinking-container');
			if (existingContainer) {
				existingContainer.remove();
			}
			this.thinkingViewState.delete(message.id);
			return;
		}

		const thinkingLines = this.getThinkingLines(blocks);
		const totalCharacters = blocks.reduce((sum, block) => sum + block.length, 0);
		const state = this.getOrCreateThinkingViewState(message);
		const panel = this.getOrCreateThinkingPanelElements(contentEl, message.id);
		const previousScrollTop = panel.previewEl.scrollTop;

		if (state.expanded) {
			state.stickToBottom = this.isThinkingPreviewNearBottom(panel.previewEl);
		}

		panel.statusEl.textContent = isThinkingActive ? 'Thinking...' : 'Thought process';
		panel.metaEl.textContent = `${totalCharacters.toLocaleString()} chars`;
		this.setThinkingPanelExpanded(panel, state.expanded);

		// Only lines that changed are drawn again: while an answer streams, that is the line being
		// written and any new ones, not every line of a long thought process on every draw.
		const drawn = this.drawnThinkingLines.get(panel.previewEl) ?? [];
		const lineEls = Array.from(panel.previewEl.children);
		let keep = 0;
		while (keep < drawn.length && keep < thinkingLines.length && keep < lineEls.length && drawn[keep] === thinkingLines[keep]) keep++;
		for (const stale of lineEls.slice(keep)) stale.remove();
		for (const line of thinkingLines.slice(keep)) {
			const lineEl = panel.previewEl.createDiv({
				cls: 'local-llm-thinking-preview-line'
			});
			await MarkdownRenderer.render(
				this.app,
				line,
				lineEl,
				'',
				this
			);
		}
		this.drawnThinkingLines.set(panel.previewEl, thinkingLines);

		if (!state.expanded) {
			return;
		}

		if (state.stickToBottom) {
			panel.previewEl.scrollTop = panel.previewEl.scrollHeight;
			return;
		}

		panel.previewEl.scrollTop = Math.min(
			previousScrollTop,
			Math.max(0, panel.previewEl.scrollHeight - panel.previewEl.clientHeight)
		);
	}

	private getThinkingLines(blocks: string[]): string[] {
		if (blocks.length === 0) {
			return ['Analyzing...'];
		}

		const lines = blocks
			.join('\n')
			.replace(/\r/g, '')
			.split('\n')
			.map(line => line.trim())
			.filter(line => line.length > 0);

		if (lines.length === 0) {
			return ['Analyzing...'];
		}

		return lines;
	}

	private handleStreamingError(messageId: string, error: Error) {
		const message = this.messages.find(m => m.id === messageId);
		if (message) {
			message.content = error.message;
			message.isStreaming = false;
			message.thinkingBlocks = undefined;
			this.streamingThinkingState.delete(messageId);
			this.thinkingViewState.delete(messageId);
			void this.stopStreamingRender(messageId);
			void this.rerenderMessage(message);
		}
		LoggingUtility.error('Error calling local LLM:', error);
	}

	private async addMessage(message: ChatMessage): Promise<void> {
		this.messages.push(message);
		if (message.role === 'user') this.updatePlaceholder();
		// Sending a question always brings the conversation back into view.
		if (message.role === 'user') this.followOutput = true;
		await this.renderMessage(message);
	}

	/**
	 * Renders a message again in place of its current element. The old element stays until the
	 * new one is ready, so the scroll position holds when the reader has scrolled up.
	 */
	private async rerenderMessage(message: ChatMessage): Promise<void> {
		const previous = this.messageContainer.querySelector(`[data-message-id="${message.id}"]`);
		const fresh = await this.renderMessage(message);
		if (previous && previous !== fresh) {
			previous.replaceWith(fresh);
		}
		this.scrollToBottomIfFollowing();
	}

	/** Keeps the newest output in view, unless the reader has scrolled up. */
	private scrollToBottomIfFollowing(): void {
		if (!this.followOutput) return;
		this.messageContainer.scrollTop = this.messageContainer.scrollHeight;
	}

	private removeMessage(messageId: string) {
		const messageElement = this.messageContainer.querySelector(`[data-message-id="${messageId}"]`);
		if (messageElement) {
			messageElement.remove();
		}
		this.messages = this.messages.filter(m => m.id !== messageId);
		this.streamingThinkingState.delete(messageId);
		this.thinkingViewState.delete(messageId);
		void this.stopStreamingRender(messageId);
	}

	private async renderMessage(message: ChatMessage): Promise<HTMLElement> {
		const messageEl = this.messageContainer.createDiv({
			cls: `local-llm-message local-llm-message-${message.role}`,
			attr: { 'data-message-id': message.id }
		});

		// Only the user's messages sit in a bubble; assistant replies are inline text.
		const contentParent = message.role === 'user'
			? messageEl.createDiv({ cls: 'local-llm-message-bubble' })
			: messageEl;
		const contentEl = contentParent.createDiv({
			cls: 'local-llm-message-content'
		});

		// Render markdown for assistant messages, plain text for user messages.
		if (message.role === 'assistant') {
			await this.renderAssistantMessageContent(contentEl, message);

			// Add refresh button for installation messages (welcome messages with installation instructions)
			if (!message.isStreaming && message.id === 'welcome' && message.content.includes('Welcome to Private Local AI!')) {
				const refreshButton = messageEl.createEl('button', {
					cls: 'local-llm-refresh-button',
					text: '🔄 Test connection',
					attr: { 'aria-label': 'Test connection to LLM server', 'type': 'button' }
				});

				refreshButton.addEventListener('click', () => { void (async () => {
					// Show loading state
					refreshButton.textContent = '🔄 Testing...';
					refreshButton.disabled = true;

					try {
						// Update LLM service with current settings
						this.updateLLMServiceFromSettings();

						// Check again; the instructions change if the problem did (e.g. server now up, but no model).
						const welcomeText = await ChatView.getWelcomeMessage(this.llmService);
						const connected = welcomeText === null;
						const welcomeMessage = this.messages.find(m => m.id === 'welcome');
						if (welcomeMessage && welcomeMessage.content !== welcomeText) {
							this.welcomeCheck++;
							await this.setWelcome(welcomeText);
						} else if (!connected) {
							refreshButton.textContent = '🔄 Test connection';
							refreshButton.disabled = false;
						}
						new Notice(connected
							? '✅ Connection successful! You can now start chatting.'
							: '❌ Not ready yet. Follow the steps in the chat and try again.', 3000);
					} catch (error) {
						LoggingUtility.error('Error testing connection:', error);
						new Notice('❌ Connection failed. Please check your server settings.', 3000);
						refreshButton.textContent = '🔄 Test connection';
						refreshButton.disabled = false;
					}
				})(); });
			}
		} else {
			// Plain text for user messages
			contentEl.setText(message.content);
		}

		// Show used notes information for assistant messages
		if (message.role === 'assistant' && message.usedNotes && message.usedNotes.length > 0) {
			const deduplicatedNotes = this.deduplicateNotesByPath(message.usedNotes);

			const notesInfoEl = messageEl.createDiv({
				cls: 'local-llm-used-notes'
			});

			const notesHeader = notesInfoEl.createDiv({
				cls: 'local-llm-used-notes-header'
			});

			// Create header text
			notesHeader.createSpan({
				text: `📚 Read ${deduplicatedNotes.length} note${deduplicatedNotes.length > 1 ? 's' : ''}:`
			});

			// Create toggle link
			const toggleLink = notesHeader.createEl('a', {
				cls: 'local-llm-context-toggle',
				text: this.plugin.settings.contextNotesVisible ? 'Hide' : 'Show'
			});

			// Add click handler for toggle
			toggleLink.addEventListener('click', (e) => { void (async () => {
				e.preventDefault();
				const currentVisibility = this.plugin.settings.contextNotesVisible;
				const newVisibility = !currentVisibility;

				// Update setting
				this.plugin.settings.contextNotesVisible = newVisibility;
				await this.plugin.saveSettings();

				// Update toggle text
				toggleLink.textContent = newVisibility ? 'Hide' : 'Show';

				// Show/hide notes list
				if (newVisibility) {
					notesList.removeClass('local-llm-used-notes-list-hidden');
				} else {
					notesList.addClass('local-llm-used-notes-list-hidden');
				}
			})(); });

			const notesList = notesInfoEl.createDiv({
				cls: `local-llm-used-notes-list ${this.plugin.settings.contextNotesVisible ? '' : 'local-llm-used-notes-list-hidden'}`
			});

			deduplicatedNotes.forEach(note => {
				const noteEl = notesList.createDiv({
					cls: 'local-llm-used-note-item'
				});

				noteEl.createSpan({
					cls: 'local-llm-used-note-title',
					text: note.title
				});

				noteEl.createSpan({
					cls: 'local-llm-used-note-path',
					text: ` (${note.path})`
				});

				// Make the note clickable to open it
				noteEl.addClass('local-llm-note-clickable');
				noteEl.addEventListener('click', () => {
					void this.app.workspace.openLinkText(note.path, '', true);
				});
			});
		}

		// Actions row under the message. Its height is always reserved, so showing the
		// user bubble's copy button on hover never shifts the layout.
		const actionsEl = messageEl.createDiv({
			cls: 'local-llm-message-actions'
		});

		if (!message.isStreaming) {
			const copyButton = actionsEl.createEl('button', {
				cls: 'clickable-icon local-llm-copy-button',
				attr: { 'aria-label': 'Copy message', 'type': 'button' }
			});
			setIcon(copyButton, 'copy');

			copyButton.addEventListener('click', () => { void (async () => {
				await navigator.clipboard.writeText(message.content);

				// Brief confirmation, then back to the copy icon.
				setIcon(copyButton, 'check');
				copyButton.classList.add('copied');

				window.setTimeout(() => {
					setIcon(copyButton, 'copy');
					copyButton.classList.remove('copied');
				}, 1000);
			})(); });
		}

		const timestampEl = actionsEl.createSpan({
			cls: 'local-llm-message-timestamp'
		});

		timestampEl.setText(message.timestamp.toLocaleTimeString());

		this.scrollToBottomIfFollowing();
		return messageEl;
	}

	private deduplicateNotesByPath(notes: UsedNote[]): UsedNote[] {
		const seenPaths = new Set<string>();

		return notes.filter((note) => {
			if (seenPaths.has(note.path)) {
				return false;
			}
			seenPaths.add(note.path);
			return true;
		});
	}

	private stopStreaming() {
		if (this.currentAbortController) {
			this.currentAbortController.abort();
		}
		this.isStreaming = false;
		this.setSendButtonEnabled(true);
		this.showStopButton(false);
		this.currentAbortController = null;

		// Finalize the current streaming message as-is
		const streamingMessage = this.messages.find(m => m.isStreaming);
		if (streamingMessage) {
			streamingMessage.isStreaming = false;
			// Let a draw in progress finish, then re-render without the streaming cursor
			void this.stopStreamingRender(streamingMessage.id)
				.then(() => this.finalizeStreamingMessage(streamingMessage.id));
		}
	}

	private async startNewChat() {
		// Stop any ongoing streaming
		if (this.isStreaming) {
			this.stopStreaming();
		}

		// Clear all messages and the agent's conversation
		this.chatAgent.reset();
		this.clearChatDisplay();
		this.chatId = null;
		this.chatCreatedAt = null;
		this.generatedTitle = null;
		this.hideHistory();

		// Add new welcome message, checking the server the settings point at now
		this.updateLLMServiceFromSettings();
		await this.showWelcome();

		// Clear input field
		this.clearInput();
		this.inputElement.focus();
	}

	/**
	 * Sends a question from an "Ask about this note" action. A chat that already has questions
	 * is put aside (it stays in the history) so the answer is about this note alone.
	 */
	async askAbout(prompt: string): Promise<void> {
		if (this.messages.some(m => m.role === 'user') || this.isStreaming) {
			await this.startNewChat();
		} else if (this.historyOpen) {
			this.hideHistory();
		}
		this.inputElement.value = prompt;
		this.resizeInput();
		await this.sendMessage();
	}

	/** "Where should we start?" in a new chat, "Ask Private Local AI" once something was asked. */
	private updatePlaceholder(): void {
		const started = this.messages.some(m => m.role === 'user');
		this.inputElement.setAttribute('placeholder', started ? FOLLOW_UP_PLACEHOLDER : INPUT_PLACEHOLDER);
	}

	private clearChatDisplay(): void {
		this.contextStatus = null;
		this.compactionFailed = false;
		this.refreshContextNotice();
		this.messages = [];
		this.updatePlaceholder();
		this.messageContainer.empty();
		this.followOutput = true;
		this.streamingThinkingState.clear();
		this.thinkingViewState.clear();
		for (const pacer of this.streamingPacers.values()) void pacer.stop();
		this.streamingPacers.clear();
	}

	/** Writes this chat to the history (in the background), when saving is on and something was asked. */
	private saveChat(): void {
		const history = this.plugin.chatHistory;
		if (!history || this.plugin.settings.saveChatHistory === false) return;
		const messages: SavedChatMessage[] = this.messages
			.filter(m => m.id !== 'welcome' && !m.isStreaming)
			.map(m => ({
				id: m.id,
				role: m.role,
				content: m.content,
				timestamp: m.timestamp.toISOString(),
				...(m.usedNotes ? { usedNotes: m.usedNotes } : {}),
				...(m.thinkingBlocks ? { thinkingBlocks: m.thinkingBlocks } : {})
			}));
		if (!messages.some(m => m.role === 'user')) return;
		const now = new Date();
		this.chatId ??= newChatId(now);
		this.chatCreatedAt ??= now.toISOString();
		const chat: SavedChat = {
			version: 1,
			id: this.chatId,
			title: this.generatedTitle ?? chatTitle(messages),
			...(this.generatedTitle ? { titleGenerated: true } : {}),
			createdAt: this.chatCreatedAt,
			updatedAt: now.toISOString(),
			messages,
			agentMessages: [...(this.chatAgent.messages ?? [])]
		};
		this.historySaved = this.historySaved
			.then(async () => {
				await history.save(chat);
				await history.prune(MAX_SAVED_CHATS);
			})
			.catch(error => LoggingUtility.error('Could not save the chat:', error));
	}

	/**
	 * Asks the local model for a short title once the chat has its first answer, and saves it.
	 * Runs in the background: the chat keeps the title made from its first question until then,
	 * and keeps it for good if the model can't give one.
	 */
	private nameChat(): void {
		const history = this.plugin.chatHistory;
		const id = this.chatId;
		if (!history || !id || this.plugin.settings.saveChatHistory === false) return;
		if (this.generatedTitle || this.titledChatId === id) return;
		const messages: SavedChatMessage[] = this.messages
			.filter(m => m.id !== 'welcome' && !m.isStreaming && m.content.trim().length > 0)
			.map(m => ({ id: m.id, role: m.role, content: m.content, timestamp: m.timestamp.toISOString() }));
		if (!messages.some(m => m.role === 'assistant')) return;
		this.titledChatId = id;
		const llm = this.llmService;
		void (async () => {
			const title = await generateChatTitle((request) => llm.complete(request), messages);
			// The user may have started another chat or deleted this one meanwhile.
			if (!title || this.chatId !== id) return;
			this.generatedTitle = title;
			this.historySaved = this.historySaved
				.then(async () => {
					await history.setTitle(id, title);
					if (this.historyOpen) await this.showHistory();
				})
				.catch(error => LoggingUtility.error('Could not save the chat title:', error));
		})();
	}

	private get historyOpen(): boolean {
		return this.historyPanel.classList.contains('local-llm-history-visible');
	}

	private hideHistory(): void {
		this.historyPanel.empty();
		this.historyPanel.removeClass('local-llm-history-visible');
		this.historyPanel.addClass('local-llm-history-hidden');
		this.messageContainer.removeClass('local-llm-messages-hidden');
	}

	private async toggleHistory(): Promise<void> {
		if (this.historyOpen) {
			this.hideHistory();
			return;
		}
		await this.showHistory();
	}

	/** Lists saved chats in the pane; clicking one reopens it. */
	private async showHistory(): Promise<void> {
		let chats: ChatSummary[] = [];
		try {
			await this.historySaved;
			await this.plugin.applyChatRetention?.();
			chats = (await this.plugin.chatHistory?.list()) ?? [];
		} catch (error) {
			LoggingUtility.error('Could not list saved chats:', error);
		}
		this.historyPanel.empty();
		this.historyPanel.removeClass('local-llm-history-hidden');
		this.historyPanel.addClass('local-llm-history-visible');
		this.messageContainer.addClass('local-llm-messages-hidden');

		const top = this.historyPanel.createDiv({ cls: 'local-llm-history-top' });
		top.createSpan({ cls: 'local-llm-history-heading', text: 'Saved chats' });
		const actions = top.createDiv({ cls: 'local-llm-history-actions' });
		if (chats.length > 0) this.addClearAllButton(actions);
		const back = actions.createEl('button', { cls: 'local-llm-history-back', text: 'Back to chat', attr: { type: 'button' } });
		back.addEventListener('click', () => this.hideHistory());

		const keep = this.historyPanel.createEl('label', { cls: 'local-llm-history-retention' });
		keep.createSpan({ text: 'Keep chats for' });
		const select = keep.createEl('select', { cls: 'dropdown local-llm-history-retention-select' });
		for (const choice of CHAT_RETENTION_CHOICES) select.createEl('option', { text: choice.label }).value = String(choice.days);
		select.value = String(this.plugin.settings.chatRetentionDays ?? 0);
		select.addEventListener('change', () => { void (async () => {
			const removed = await this.plugin.setChatRetention(Number(select.value));
			if (removed > 0) new Notice(`Deleted ${removed} saved chat${removed === 1 ? '' : 's'} older than that.`);
			await this.showHistory();
		})(); });

		if (chats.length === 0) {
			this.historyPanel.createDiv({
				cls: 'local-llm-history-empty',
				text: this.plugin.settings.saveChatHistory === false
					? 'Saving chats is turned off in settings.'
					: 'No saved chats yet. Chats are saved here after the first answer.'
			});
			return;
		}

		const list = this.historyPanel.createDiv({ cls: 'local-llm-history-list' });
		for (const chat of chats) {
			const row = list.createDiv({
				cls: 'local-llm-history-item' + (chat.id === this.chatId ? ' is-current' : ''),
				attr: { 'data-chat-id': chat.id }
			});
			const open = row.createEl('button', { cls: 'local-llm-history-open', attr: { type: 'button', 'aria-label': `Open chat: ${chat.title}` } });
			open.createDiv({ cls: 'local-llm-history-title', text: chat.title });
			open.createDiv({
				cls: 'local-llm-history-meta',
				text: `${new Date(chat.updatedAt).toLocaleString()} · ${chat.messageCount} message${chat.messageCount === 1 ? '' : 's'}`
			});
			open.addEventListener('click', () => void this.resumeChat(chat.id));
			const remove = row.createEl('button', { cls: 'local-llm-history-delete', attr: { type: 'button', 'aria-label': 'Delete this chat' } });
			setIcon(remove, 'trash');
			remove.addEventListener('click', () => { void (async () => {
				try {
					await this.plugin.chatHistory.delete(chat.id);
				} catch (error) {
					LoggingUtility.error('Could not delete the chat:', error);
				}
				if (chat.id === this.chatId) {
					this.chatId = null;
					this.chatCreatedAt = null;
					this.generatedTitle = null;
				}
				await this.showHistory();
			})(); });
		}
	}

	/** "Delete all" in the History header. Needs a second click, so one stray click can't wipe the history. */
	private addClearAllButton(parent: HTMLElement): void {
		const clearAll = parent.createEl('button', {
			cls: 'local-llm-history-clear mod-warning',
			text: 'Delete all',
			attr: { type: 'button', 'aria-label': 'Delete all saved chats' }
		});
		let armed = false;
		clearAll.addEventListener('click', () => { void (async () => {
			if (!armed) {
				armed = true;
				clearAll.setText('Click again to delete');
				window.setTimeout(() => {
					if (!armed) return;
					armed = false;
					clearAll.setText('Delete all');
				}, 4000);
				return;
			}
			armed = false;
			let removed = 0;
			try {
				removed = await this.plugin.chatHistory.clear();
			} catch (error) {
				LoggingUtility.error('Could not delete saved chats:', error);
			}
			// The open chat was one of them, so keep it from being saved again under its old id.
			this.chatId = null;
			this.chatCreatedAt = null;
			this.generatedTitle = null;
			new Notice(removed === 0 ? 'No saved chats to delete.' : `Deleted ${removed} saved chat${removed === 1 ? '' : 's'}.`);
			await this.showHistory();
		})(); });
	}

	/** Reopens a saved chat: shows its messages and gives the agent its earlier context. */
	async resumeChat(id: string): Promise<void> {
		const chat = await this.plugin.chatHistory?.load(id);
		if (!chat) {
			new Notice('That chat could not be opened.', 3000);
			await this.showHistory();
			return;
		}
		if (this.isStreaming) this.stopStreaming();
		this.welcomeCheck++;
		this.clearChatDisplay();
		this.chatAgent.restore(chat.agentMessages as AgentMessage[]);
		this.refreshContextNotice();
		this.chatId = chat.id;
		this.chatCreatedAt = chat.createdAt;
		this.generatedTitle = chat.titleGenerated ? chat.title : null;
		this.hideHistory();
		for (const saved of chat.messages) {
			await this.addMessage({
				id: saved.id,
				role: saved.role,
				content: saved.content,
				timestamp: new Date(saved.timestamp),
				...(saved.usedNotes ? { usedNotes: saved.usedNotes } : {}),
				...(saved.thinkingBlocks ? { thinkingBlocks: saved.thinkingBlocks } : {})
			});
		}
		this.clearInput();
		this.inputElement.focus();
	}

	private copyEntireConversation() {
		// Filter out welcome message and format conversation
		const conversationMessages = this.messages
			.filter(m => m.id !== 'welcome')
			.map(m => {
				const timestamp = m.timestamp.toLocaleString();
				const role = m.role === 'user' ? 'You' : 'Assistant';
				return `[${timestamp}] ${role}:\n${m.content}\n`;
			});

		const conversationText = conversationMessages.join('\n---\n\n');

		// Copy to clipboard
		void navigator.clipboard.writeText(conversationText).then(() => {
			new Notice('✅ Conversation copied to clipboard!', 2000);
		});
	}

	/** Resolves when the welcome message reflects the server check. For tests; nothing in the UI waits on it. */
	welcomeReady: Promise<void> = Promise.resolve();
	private welcomeCheck = 0;
	private serverNotice: HTMLElement | null = null;

	private contextNotice: HTMLElement | null = null;
	/** How full the model's context was at the last request of this chat. */
	private contextStatus: ContextStatus | null = null;
	private compactionFailed = false;

	/** Shows, updates or hides the notice about the model's context for this chat. */
	private refreshContextNotice(): void {
		const el = this.contextNotice;
		if (!el) return;
		// A reopened chat that was summarized says so before its next question.
		const status = this.contextStatus ?? (isCompacted(this.chatAgent.messages ?? [])
			? { modelId: '', contextWindow: 0, contextKnown: false, usedTokens: 0, fullness: 0, trimmed: false, compacted: true }
			: null);
		const warning = contextWarning(status, this.plugin.settings.serverType, this.compactionFailed);
		el.empty();
		el.removeClass('is-error', 'is-warning', 'is-info');
		el.toggleClass('local-llm-hidden', warning === null);
		if (!warning) return;
		el.addClass(`is-${warning.level}`);
		const icon = el.createSpan({ cls: 'local-llm-context-notice-icon' });
		setIcon(icon, warning.level === 'info' ? 'info' : 'alert-triangle');
		el.createSpan({ cls: 'local-llm-context-notice-text', text: warning.text });
		if (warning.offerNewChat) {
			const button = el.createEl('button', { cls: 'local-llm-context-new-chat', attr: { type: 'button', 'aria-label': 'Start a new chat' } });
			setIcon(button.createSpan(), 'square-pen');
			button.createSpan({ text: 'New chat' });
			button.addEventListener('click', () => void this.startNewChat());
		}
	}

	/** Shows or hides the warning that the server is not on this computer or the local network. */
	refreshServerNotice(): void {
		if (!this.serverNotice) return;
		const text = remoteServerWarning(this.plugin.settings.apiEndpoint);
		this.serverNotice.setText(text ?? '');
		this.serverNotice.toggleClass('local-llm-hidden', text === null);
	}

	/**
	 * Checks the server in the background. The chat starts empty; a first message appears
	 * only when there is something the user has to do (start the local server, download a model).
	 */
	private async showWelcome(): Promise<void> {
		const check = ++this.welcomeCheck;
		this.welcomeReady = (async () => {
			let text: string | null;
			try {
				text = await ChatView.getWelcomeMessage(this.llmService, this.plugin.settings.serverType);
			} catch (error) {
				LoggingUtility.warn('Could not build the welcome message:', error);
				text = setupInstructions(this.plugin.settings.serverType);
			}
			// A newer chat or check has replaced this one.
			if (check !== this.welcomeCheck) return;
			await this.setWelcome(text);
		})();
	}

	/**
	 * Shows `text` as the first message, above anything already in the chat, or removes
	 * that message when there is nothing to say (null).
	 */
	private async setWelcome(text: string | null): Promise<void> {
		let message = this.messages.find(m => m.id === 'welcome');
		const previous = this.messageContainer.querySelector('[data-message-id="welcome"]');
		if (text === null) {
			this.messages = this.messages.filter(m => m.id !== 'welcome');
			previous?.remove();
			return;
		}
		if (message?.content === text) return;
		if (message) {
			message.content = text;
		} else {
			message = { id: 'welcome', role: 'assistant', content: text, timestamp: new Date() };
			this.messages.unshift(message);
		}
		await this.renderMessage(message);
		const rendered = this.messageContainer.querySelectorAll('[data-message-id="welcome"]');
		const fresh = rendered[rendered.length - 1];
		if (previous && previous !== fresh) previous.remove();
		if (fresh) this.messageContainer.prepend(fresh);
	}

	/**
	 * What to tell the user before they start: nothing (null) when the server is usable,
	 * otherwise what to do (start the local server, or download a model).
	 */
	private static async getWelcomeMessage(llmService: LLMService, serverType?: ServerType): Promise<string | null> {
		let status: ServerStatus | undefined;
		try {
			status = await llmService.getServerStatus?.();
		} catch (error) {
			LoggingUtility.warn('Could not check the LLM server:', error);
		}
		if (status?.state === 'ready') return null;
		if (status?.state === 'no-models') return welcomeNoModelsMessage(serverType);
		if (status?.state === 'offline') return setupInstructions(serverType);

		// A server that can't list its models: find out by asking it something.
		const testResult = await llmService.testConnection();
		return testResult.success ? null : setupInstructions(serverType);
	}
}
