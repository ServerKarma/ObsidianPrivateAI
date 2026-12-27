/**
 * The logic behind the first-run setup wizard: find the local AI servers running on this
 * computer, suggest a model that suits it, and check a model answers.
 *
 * Only the usual localhost address of each server is ever asked. Nothing else on the
 * network, and nothing on the internet, is contacted.
 */
import { ChatModelInfo, createLLMService } from './LLMService';
import { RECOMMENDED_MODELS, RecommendedModel } from './modelGuidance';
import { ServerType, serverProfile } from './localServers';

/** The servers the wizard looks for, in the order it lists them. */
export const WIZARD_SERVERS: ServerType[] = ['lmstudio', 'ollama', 'llamacpp', 'jan'];

export type WizardModel = ChatModelInfo & { sizeBytes?: number };

export interface DetectedServer {
	type: ServerType;
	name: string;
	endpoint: string;
	/**
	 * - running: it answered and listed at least one chat model
	 * - no-models: it answered but has no chat model downloaded
	 * - not-found: nothing answered at its usual address, or what answered isn't a local AI server
	 */
	state: 'running' | 'no-models' | 'not-found';
	models: WizardModel[];
}

/** Lists one server's chat models; the wizard's only way of asking a server anything. */
export type ModelLister = (type: ServerType, endpoint: string) => Promise<{ reached: boolean; listed: boolean; models: WizardModel[] }>;

const listWithLLMService: ModelLister = (type, endpoint) =>
	createLLMService({ apiEndpoint: endpoint, serverType: type }).listChatModels();

/** True only for an address on this computer: the wizard never probes anything else. */
export function isThisComputer(endpoint: string): boolean {
	try {
		const host = new URL(endpoint).hostname.toLowerCase();
		return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
	} catch {
		return false;
	}
}

/** Asks each server at its usual localhost address, all at once, which chat models it has. */
export async function detectLocalServers(list: ModelLister = listWithLLMService): Promise<DetectedServer[]> {
	return Promise.all(WIZARD_SERVERS.map(async (type): Promise<DetectedServer> => {
		const profile = serverProfile(type);
		const endpoint = profile.defaultEndpoint;
		const found: DetectedServer = { type, name: profile.name, endpoint, state: 'not-found', models: [] };
		if (!isThisComputer(endpoint)) return found;
		try {
			const result = await list(type, endpoint);
			if (!result.reached || !result.listed) return found;
			return { ...found, state: result.models.length > 0 ? 'running' : 'no-models', models: result.models };
		} catch {
			return found;
		}
	}));
}

const GB = 1024 ** 3;

/** The recommended model for a computer with this much memory (bytes), or the default when unknown. */
export function recommendedForMemory(memoryBytes: number | undefined): RecommendedModel {
	if (memoryBytes !== undefined && memoryBytes > 0 && memoryBytes < 15 * GB) return RECOMMENDED_MODELS[1];
	return RECOMMENDED_MODELS[0];
}

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Whether a server's model id is the given recommended model, e.g. "google/gemma-4-e4b" or "gemma4:e4b" for "Gemma 4 E4B". */
export function isModelNamed(id: string, name: string): boolean {
	return squash(id).includes(squash(name));
}

/** A model file this big leaves too little memory for the computer to run alongside it. */
export function tooBigFor(model: WizardModel, memoryBytes: number | undefined): boolean {
	if (!model.sizeBytes || !memoryBytes) return false;
	return model.sizeBytes > memoryBytes * 0.7;
}

/**
 * The model to suggest: one already loaded that can use tools (no wait to load another),
 * else the recommended model for this much memory if it is downloaded, else the largest
 * tool-capable model that fits in memory, else the smallest model.
 */
export function suggestModel(models: WizardModel[], memoryBytes: number | undefined): WizardModel | undefined {
	if (models.length === 0) return undefined;
	const canUseTools = (m: WizardModel) => m.toolUse !== false;
	const fits = (m: WizardModel) => !tooBigFor(m, memoryBytes);
	const loaded = models.find((m) => m.loaded && canUseTools(m) && fits(m));
	if (loaded) return loaded;
	const recommended = recommendedForMemory(memoryBytes);
	const named = models.find((m) => isModelNamed(m.id, recommended.name) && canUseTools(m));
	if (named) return named;
	const able = models.filter((m) => canUseTools(m) && fits(m));
	if (able.length > 0) {
		return able.reduce((best, m) => ((m.sizeBytes ?? 0) > (best.sizeBytes ?? 0) ? m : best));
	}
	return models.reduce((best, m) => ((m.sizeBytes ?? Infinity) < (best.sizeBytes ?? Infinity) ? m : best));
}

/** "4.2 GB", for a model's size or the computer's memory. */
export function formatBytes(bytes: number): string {
	const gb = bytes / GB;
	return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
}

/** One line about a model for the picker, e.g. "gemma4:e4b (loaded, tools, images, 9.6 GB)". */
export function modelLabel(model: WizardModel, suggested: boolean): string {
	const facts = [
		model.loaded ? 'loaded' : '',
		model.toolUse === true ? 'tools' : model.toolUse === false ? 'no tools' : '',
		model.vision ? 'images' : '',
		model.sizeBytes ? formatBytes(model.sizeBytes) : '',
	].filter(Boolean);
	return `${suggested ? '★ ' : ''}${model.id}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}`;
}

/** The question the wizard asks to check a model answers. */
export const TEST_QUESTION = 'In one short sentence, say hello and tell me you are ready to help with my notes.';
