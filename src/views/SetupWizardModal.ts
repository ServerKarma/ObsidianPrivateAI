import { App, ButtonComponent, DropdownComponent, Modal } from 'obsidian';
import { totalmem } from 'os';
import { createLLMService } from '../services/LLMService';
import { RECOMMENDED_MODELS } from '../services/modelGuidance';
import { ServerType, serverProfile } from '../services/localServers';
import {
	DetectedServer,
	detectLocalServers,
	formatBytes,
	ModelLister,
	modelLabel,
	recommendedForMemory,
	suggestModel,
	TEST_QUESTION,
	tooBigFor,
	WizardModel,
} from '../services/setupWizard';
import { LoggingUtility } from '../utils/LoggingUtility';

/** What the wizard sets up when the user finishes it. */
export interface WizardChoice {
	serverType: ServerType;
	apiEndpoint: string;
	model: string;
}

export interface SetupWizardOptions {
	/** The API key in settings, sent only to the server type it was saved for. */
	current: { serverType: ServerType; apiKey?: string };
	/** Saves the choice. */
	apply: (choice: WizardChoice) => Promise<void>;
	/** Opens the chat after a finished setup. */
	openChat: () => void;
	/** Called once the window closes, finished or not. */
	onClosed?: (finished: boolean) => void;
	/** For tests: how servers are asked for their models. */
	list?: ModelLister;
}

/** The computer's memory in bytes, or undefined if it can't be read. */
function memoryBytes(): number | undefined {
	try {
		const bytes = totalmem();
		return bytes > 0 ? bytes : undefined;
	} catch {
		return undefined;
	}
}

/**
 * First-run setup: finds LM Studio, Ollama, llama.cpp or Jan running on this computer,
 * suggests a model that suits its memory, and asks the model one test question. Only the
 * localhost address of each server is contacted.
 */
export class SetupWizardModal extends Modal {
	private servers: DetectedServer[] = [];
	private server: DetectedServer | undefined;
	private model: WizardModel | undefined;
	private finished = false;
	private readonly memory = memoryBytes();
	/** Bumped on every step change, so a late answer from an earlier step is dropped. */
	private step = 0;

	constructor(app: App, private readonly options: SetupWizardOptions) {
		super(app);
	}

	onOpen(): void {
		this.modalEl.addClass('local-llm-setup-modal');
		this.setTitle('Set up Private Local AI');
		void this.findServers();
	}

	onClose(): void {
		this.step++;
		this.contentEl.empty();
		this.options.onClosed?.(this.finished);
	}

	/** A fresh page for a step, with its progress line. */
	private page(number: 1 | 2 | 3, heading: string): HTMLElement {
		this.step++;
		const { contentEl } = this;
		contentEl.empty();
		const steps = contentEl.createDiv({ cls: 'local-llm-setup-steps' });
		(['Find your server', 'Choose a model', 'Try it'] as const).forEach((label, i) => {
			steps.createSpan({
				cls: `local-llm-setup-step${i + 1 === number ? ' is-current' : ''}${i + 1 < number ? ' is-done' : ''}`,
				text: `${i + 1}. ${label}`,
			});
		});
		contentEl.createEl('p', { cls: 'local-llm-setup-heading', text: heading });
		return contentEl.createDiv({ cls: 'local-llm-setup-body' });
	}

	private actions(): HTMLElement {
		return this.contentEl.createDiv({ cls: 'local-llm-setup-actions' });
	}

	private async findServers(): Promise<void> {
		const body = this.page(1, 'Looking for a local AI server on this computer…');
		const step = this.step;
		body.createEl('p', {
			cls: 'local-llm-setup-note',
			text: 'Private Local AI checks the usual address of LM Studio, Ollama, llama.cpp and Jan on this computer (localhost). Nothing is sent anywhere else.',
		});
		body.createDiv({ cls: 'local-llm-setup-spinner' });
		const servers = await detectLocalServers(this.options.list);
		if (step !== this.step) return;
		this.servers = servers;
		const running = servers.filter((s) => s.state !== 'not-found');
		// Keep the server picked before searching again, else the one in settings, else the first with models.
		const preferred = this.server?.type ?? this.options.current.serverType;
		this.server = running.find((s) => s.type === preferred)
			?? running.find((s) => s.state === 'running')
			?? running[0];
		this.showServers();
	}

	private showServers(): void {
		const found = this.servers.filter((s) => s.state !== 'not-found');
		const body = this.page(1, found.length > 0
			? `Found ${found.length === 1 ? found[0].name : `${found.length} local AI servers`} on this computer.`
			: 'No local AI server is running on this computer yet.');

		const list = body.createDiv({ cls: 'local-llm-setup-servers' });
		for (const s of this.servers) {
			const row = list.createDiv({ cls: `local-llm-setup-server is-${s.state}` });
			const selectable = s.state !== 'not-found';
			if (selectable) {
				row.addClass('is-selectable');
				row.toggleClass('is-selected', s === this.server);
				row.setAttr('role', 'radio');
				row.setAttr('tabindex', '0');
				row.setAttr('aria-checked', String(s === this.server));
				const choose = () => { this.server = s; this.showServers(); };
				row.addEventListener('click', choose);
				row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
			}
			row.createSpan({ cls: 'local-llm-setup-server-name', text: s.name });
			const models = s.models.length;
			row.createSpan({
				cls: 'local-llm-setup-server-state',
				text: s.state === 'running' ? `Running, ${models} model${models === 1 ? '' : 's'}`
					: s.state === 'no-models' ? 'Running, no model downloaded'
						: 'Not running',
			});
		}

		if (found.length === 0) {
			body.createEl('p', { text: 'Install one of these and start its local server, then search again:' });
			const ul = body.createEl('ul', { cls: 'local-llm-setup-install' });
			for (const s of this.servers) {
				const profile = serverProfile(s.type);
				const li = ul.createEl('li');
				li.createEl('a', { text: profile.name, href: profile.homepage });
				li.appendText(`: ${plainText(profile.startSteps[0])}`);
			}
			body.createEl('p', {
				cls: 'local-llm-setup-note',
				text: 'Running a server somewhere else, or on another port? Close this and enter its address in the plugin\'s options.',
			});
		}

		const actions = this.actions();
		new ButtonComponent(actions).setButtonText('Search again').onClick(() => void this.findServers());
		if (found.length > 0) {
			new ButtonComponent(actions).setButtonText('Next').setCta().onClick(() => this.showModels());
		}
	}

	private showModels(): void {
		const server = this.server;
		if (!server) return this.showServers();
		const recommended = recommendedForMemory(this.memory);
		const profile = serverProfile(server.type);
		const body = this.page(2, `Choose a model in ${server.name}.`);

		if (this.memory) {
			body.createEl('p', {
				cls: 'local-llm-setup-note',
				text: `This computer has ${formatBytes(this.memory)} of memory, so ${profile.modelName(recommended.name)} (${recommended.fits}) suits it.`,
			});
		}

		if (server.models.length === 0) {
			body.createEl('p', { text: `${server.name} has no chat model downloaded yet.` });
			const steps = profile.downloadSteps(RECOMMENDED_MODELS.map((m) => `${profile.modelName(m.name)} (${m.fits})`).join('; '));
			const ol = body.createEl('ol', { cls: 'local-llm-setup-install' });
			for (const step of steps) ol.createEl('li', { text: plainText(step).replace(/send your message again/, 'click Search again') });
			const actions = this.actions();
			new ButtonComponent(actions).setButtonText('Back').onClick(() => this.showServers());
			new ButtonComponent(actions).setButtonText('Search again').setCta().onClick(() => void this.findServers());
			return;
		}

		const suggested = suggestModel(server.models, this.memory);
		if (!this.model || !server.models.includes(this.model)) this.model = suggested;
		const picker = body.createDiv({ cls: 'local-llm-setup-model' });
		const dropdown = new DropdownComponent(picker);
		server.models.forEach((m, i) => dropdown.addOption(String(i), modelLabel(m, m === suggested)));
		dropdown.setValue(String(this.model ? server.models.indexOf(this.model) : 0));
		const hint = body.createEl('p', { cls: 'local-llm-setup-note' });
		const showHint = () => {
			const m = this.model;
			hint.removeClass('local-llm-setup-warning');
			if (!m) return hint.setText('');
			if (m.toolUse === false) {
				hint.addClass('local-llm-setup-warning');
				hint.setText(`${m.id} can't use tools, so it can't search or read your notes. Pick one that can, or download ${profile.modelName(recommended.name)}.`);
			} else if (tooBigFor(m, this.memory)) {
				hint.addClass('local-llm-setup-warning');
				hint.setText(`${m.id} is large for this computer's memory and may be slow or fail to load.`);
			} else if (m === suggested) {
				hint.setText(m.loaded ? `★ Suggested: it is already loaded and ready.` : '★ Suggested for this computer.');
			} else {
				hint.setText(m.loaded ? 'Already loaded and ready.' : `${server.name} loads it when you ask your first question.`);
			}
		};
		dropdown.onChange((value) => { this.model = server.models[Number(value)]; showHint(); });
		showHint();

		const actions = this.actions();
		new ButtonComponent(actions).setButtonText('Back').onClick(() => this.showServers());
		new ButtonComponent(actions).setButtonText('Next').setCta().onClick(() => void this.runTest());
	}

	private async runTest(): Promise<void> {
		const server = this.server;
		const model = this.model;
		if (!server || !model) return this.showModels();
		const body = this.page(3, `Asking ${model.id} a test question…`);
		const step = this.step;
		body.createEl('p', { cls: 'local-llm-setup-question', text: TEST_QUESTION });
		const status = body.createEl('p', {
			cls: 'local-llm-setup-note',
			text: model.loaded ? 'Waiting for the answer…' : `Waiting for the answer. ${server.name} loads the model first, which can take a minute.`,
		});
		body.createDiv({ cls: 'local-llm-setup-spinner' });
		const actions = this.actions();
		new ButtonComponent(actions).setButtonText('Back').onClick(() => this.showModels());

		let answer: string;
		try {
			const apiKey = this.options.current.serverType === server.type ? this.options.current.apiKey : undefined;
			const llm = createLLMService({ apiEndpoint: server.endpoint, serverType: server.type, model: model.id, apiKey });
			answer = (await llm.complete([{ role: 'user', content: TEST_QUESTION }])).trim();
			if (!answer) throw new Error(`${model.id} gave an empty answer.`);
		} catch (error) {
			if (step !== this.step) return;
			LoggingUtility.error('Setup test question failed:', error);
			this.showResult(null, error instanceof Error ? error.message : String(error));
			return;
		}
		if (step !== this.step) return;
		status.remove();
		this.showResult(answer);
	}

	private showResult(answer: string | null, error?: string): void {
		const server = this.server as DetectedServer;
		const model = this.model as WizardModel;
		const body = this.page(3, answer !== null ? `It works. ${model.id} answered:` : `${model.id} didn't answer.`);
		body.createEl('p', { cls: 'local-llm-setup-question', text: TEST_QUESTION });
		if (answer !== null) {
			body.createEl('blockquote', { cls: 'local-llm-setup-answer', text: answer });
			body.createEl('p', {
				cls: 'local-llm-setup-note',
				text: `Finish to use ${model.id} in ${server.name}. You can change this any time in the plugin's options.`,
			});
		} else {
			body.createEl('p', { cls: 'local-llm-setup-warning', text: error ?? 'Unknown error.' });
		}
		const actions = this.actions();
		new ButtonComponent(actions).setButtonText('Back').onClick(() => this.showModels());
		if (answer === null) {
			new ButtonComponent(actions).setButtonText('Try again').onClick(() => void this.runTest());
			new ButtonComponent(actions).setButtonText('Use it anyway').onClick(() => void this.finish(false));
		} else {
			new ButtonComponent(actions).setButtonText('Finish and open chat').setCta().onClick(() => void this.finish(true));
		}
	}

	private async finish(openChat: boolean): Promise<void> {
		const server = this.server as DetectedServer;
		const model = this.model as WizardModel;
		await this.options.apply({ serverType: server.type, apiEndpoint: server.endpoint, model: model.id });
		this.finished = true;
		this.close();
		if (openChat) this.options.openChat();
	}
}

/** Server steps are written in Markdown; the wizard shows them as plain text. */
function plainText(markdown: string): string {
	return markdown
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/\*\*([^*]+)\*\*/g, '$1')
		.replace(/`([^`]+)`/g, '$1');
}
