import { describe, expect, it, vi } from 'vitest';
import {
	detectLocalServers,
	isModelNamed,
	isThisComputer,
	modelLabel,
	recommendedForMemory,
	suggestModel,
	tooBigFor,
	WizardModel,
} from '../src/services/setupWizard';
import { SERVER_PROFILES } from '../src/services/localServers';

const GB = 1024 ** 3;

describe('detectLocalServers', () => {
	it('asks only the localhost address of each server', async () => {
		const list = vi.fn(async () => ({ reached: false, listed: false, models: [] }));
		await detectLocalServers(list);
		const asked = list.mock.calls.map((c) => c[1] as string);
		expect(asked).toEqual([
			SERVER_PROFILES.lmstudio.defaultEndpoint,
			SERVER_PROFILES.ollama.defaultEndpoint,
			SERVER_PROFILES.llamacpp.defaultEndpoint,
			SERVER_PROFILES.jan.defaultEndpoint,
		]);
		for (const url of asked) expect(new URL(url).hostname).toBe('localhost');
	});

	it('tells running servers, servers with no models and missing ones apart', async () => {
		const result = await detectLocalServers(async (type) => {
			if (type === 'lmstudio') return { reached: true, listed: true, models: [{ id: 'google/gemma-4-e4b', loaded: true }] };
			if (type === 'ollama') return { reached: true, listed: true, models: [] };
			if (type === 'jan') throw new Error('refused');
			return { reached: true, listed: false, models: [] }; // something else on port 8080
		});
		expect(result.map((s) => [s.type, s.state])).toEqual([
			['lmstudio', 'running'],
			['ollama', 'no-models'],
			['llamacpp', 'not-found'],
			['jan', 'not-found'],
		]);
		expect(result[0].models).toHaveLength(1);
	});
});

describe('isThisComputer', () => {
	it('accepts only this computer', () => {
		expect(isThisComputer('http://localhost:1234/v1/chat/completions')).toBe(true);
		expect(isThisComputer('http://127.0.0.1:11434/v1/chat/completions')).toBe(true);
		expect(isThisComputer('http://192.168.1.5:1234/v1/chat/completions')).toBe(false);
		expect(isThisComputer('https://example.com/v1/chat/completions')).toBe(false);
		expect(isThisComputer('not a url')).toBe(false);
	});
});

describe('model suggestions', () => {
	it('recommends the smaller model for computers under 16 GB', () => {
		expect(recommendedForMemory(8 * GB).name).toBe('Gemma 4 E2B');
		expect(recommendedForMemory(16 * GB).name).toBe('Gemma 4 E4B');
		expect(recommendedForMemory(undefined).name).toBe('Gemma 4 E4B');
	});

	it('matches recommended names in each server\'s naming', () => {
		expect(isModelNamed('google/gemma-4-e4b', 'Gemma 4 E4B')).toBe(true);
		expect(isModelNamed('gemma4:e4b', 'Gemma 4 E4B')).toBe(true);
		expect(isModelNamed('gemma4:e2b', 'Gemma 4 E4B')).toBe(false);
	});

	it('prefers a loaded model that can use tools', () => {
		const models: WizardModel[] = [
			{ id: 'gemma4:e4b', loaded: false, toolUse: true, sizeBytes: 9 * GB },
			{ id: 'qwen3:8b', loaded: true, toolUse: true, sizeBytes: 5 * GB },
		];
		expect(suggestModel(models, 32 * GB)?.id).toBe('qwen3:8b');
	});

	it('skips a loaded model that can\'t use tools for the recommended one', () => {
		const models: WizardModel[] = [
			{ id: 'old-model', loaded: true, toolUse: false },
			{ id: 'gemma4:e2b', loaded: false, toolUse: true, sizeBytes: 7 * GB },
			{ id: 'gemma4:e4b', loaded: false, toolUse: true, sizeBytes: 9 * GB },
		];
		expect(suggestModel(models, 8 * GB)?.id).toBe('gemma4:e2b');
		expect(suggestModel(models, 32 * GB)?.id).toBe('gemma4:e4b');
	});

	it('otherwise picks the largest tool model that fits in memory', () => {
		const models: WizardModel[] = [
			{ id: 'small', loaded: false, toolUse: true, sizeBytes: 2 * GB },
			{ id: 'medium', loaded: false, toolUse: true, sizeBytes: 5 * GB },
			{ id: 'huge', loaded: false, toolUse: true, sizeBytes: 40 * GB },
		];
		expect(suggestModel(models, 16 * GB)?.id).toBe('medium');
		expect(tooBigFor(models[2], 16 * GB)).toBe(true);
		expect(tooBigFor(models[2], undefined)).toBe(false);
	});

	it('returns nothing when there are no models', () => {
		expect(suggestModel([], 16 * GB)).toBeUndefined();
	});

	it('labels models with what the server reports', () => {
		expect(modelLabel({ id: 'gemma4:e4b', loaded: true, toolUse: true, vision: true, sizeBytes: 9.6 * GB }, true))
			.toBe('★ gemma4:e4b (loaded, tools, images, 9.6 GB)');
		expect(modelLabel({ id: 'm', loaded: false }, false)).toBe('m');
	});
});
