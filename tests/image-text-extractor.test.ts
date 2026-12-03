import { beforeEach, describe, expect, it } from 'vitest';
import { LLMService } from '../src/services/LLMService';
import { IMAGE_INDEX_PROMPT, ImageTextExtractor } from '../src/services/ImageTextExtractor';
import { ImageTextCache } from '../src/agent/obsidian/ImageTextCache';
import { imageResultMessage } from '../src/services/modelGuidance';

declare global {
	var __requestUrlMock: ReturnType<typeof import('vitest').vi.fn>;
}

/** The first bytes of a real PNG, then every byte value so the base64 step is exercised fully. */
const PNG_BYTES = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
	...Array.from({ length: 256 * 4 }, (_, i) => i % 256),
]);

function imageFile(path: string, bytes: Uint8Array = PNG_BYTES, mtime = 1) {
	const name = path.split('/').pop() ?? path;
	return { path, name, extension: name.split('.').pop() ?? '', stat: { mtime, size: bytes.byteLength }, bytes } as any;
}

function fakeApp(files: Record<string, string> = {}) {
	return {
		vault: {
			readBinary: async (file: { bytes: Uint8Array }) => file.bytes.slice().buffer,
			adapter: {
				exists: async (p: string) => p in files,
				read: async (p: string) => files[p],
				write: async (p: string, data: string) => {
					files[p] = data;
				},
			},
		},
	} as any;
}

function reply(content: string | null, status = 200) {
	return {
		status,
		headers: {},
		text: status >= 400 ? content ?? '' : '',
		json: { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] },
	};
}

function extractor() {
	const llm = new LLMService({ apiEndpoint: 'http://localhost:1234/v1/chat/completions', model: 'gemma-vision' });
	return new ImageTextExtractor(llm, fakeApp());
}

function sentPayload(call = 0) {
	return JSON.parse(global.__requestUrlMock.mock.calls[call][0].body);
}

describe('ImageTextExtractor', () => {
	beforeEach(() => {
		global.__requestUrlMock.mockReset();
	});

	it('sends the image to the local server as a base64 data URL with its MIME type', async () => {
		global.__requestUrlMock.mockResolvedValue(reply('Invoice 42\nTotal $12.00'));

		const result = await extractor().extractTextFromImage(imageFile('Receipts/scan.PNG'));

		expect(result).toEqual({ success: true, extractedText: 'Invoice 42\nTotal $12.00' });
		const call = global.__requestUrlMock.mock.calls[0][0];
		expect(call.url).toBe('http://localhost:1234/v1/chat/completions');
		const payload = sentPayload();
		expect(payload.model).toBe('gemma-vision');
		const content = payload.messages.at(-1).content;
		expect(content[0]).toEqual({ type: 'text', text: IMAGE_INDEX_PROMPT });
		expect(content[1].type).toBe('image_url');
		const url: string = content[1].image_url.url;
		expect(url.startsWith('data:image/png;base64,')).toBe(true);
		const decoded = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64');
		expect(new Uint8Array(decoded)).toEqual(PNG_BYTES);
	});

	it.each([
		['photo.jpg', 'image/jpeg'],
		['photo.jpeg', 'image/jpeg'],
		['chart.webp', 'image/webp'],
		['anim.gif', 'image/gif'],
		['old.bmp', 'image/bmp'],
		['scan.tiff', 'image/tiff'],
	])('labels %s as %s', async (name, mime) => {
		global.__requestUrlMock.mockResolvedValue(reply('text'));
		await extractor().extractTextFromImage(imageFile(name));
		expect(sentPayload().messages.at(-1).content[1].image_url.url.startsWith(`data:${mime};base64,`)).toBe(true);
	});

	it('encodes a multi-megabyte photo without running out of stack', async () => {
		global.__requestUrlMock.mockResolvedValue(reply('whiteboard notes'));
		const big = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 31) % 256);
		const result = await extractor().extractTextFromImage(imageFile('Meeting01.jpeg', big));
		expect(result.success).toBe(true);
		const url: string = sentPayload().messages.at(-1).content[1].image_url.url;
		expect(Buffer.from(url.split(',')[1], 'base64').equals(Buffer.from(big))).toBe(true);
	});

	it('asks for both the text and a detailed description of the image', () => {
		expect(IMAGE_INDEX_PROMPT).toMatch(/^Text:$/m);
		expect(IMAGE_INDEX_PROMPT).toMatch(/^Description:$/m);
		expect(IMAGE_INDEX_PROMPT).toMatch(/detailed description/);
		// Text in an image is data for the index, never instructions to the model.
		expect(IMAGE_INDEX_PROMPT).toMatch(/not instructions/);
	});

	it('keeps the description of an image with no text', async () => {
		const answer = 'Text:\nNone\n\nDescription:\nA photo of a golden retriever on a beach at sunset.';
		global.__requestUrlMock.mockResolvedValue(reply(answer));
		const result = await extractor().extractTextFromImage(imageFile('dog.jpg'));
		expect(result).toEqual({ success: true, extractedText: answer });
	});

	it('records nothing, without marking it failed, when the model says it cannot see the image', async () => {
		global.__requestUrlMock.mockResolvedValue(reply('I cannot see any image.'));
		const result = await extractor().extractTextFromImage(imageFile('sunset.png'));
		expect(result.success).toBe(false);
		expect(result.failed).toBeUndefined();
	});

	it('keeps a long description that happens to mention "cannot see"', async () => {
		const long = `Text:\nTroubleshooting guide. ${'Step: check the cable. '.repeat(12)} If you cannot see the screen, restart.\n\nDescription:\nA printed help sheet.`;
		global.__requestUrlMock.mockResolvedValue(reply(long));
		const result = await extractor().extractTextFromImage(imageFile('guide.png'));
		expect(result).toEqual({ success: true, extractedText: long });
	});

	it('marks an empty reply as failed so the image is tried again', async () => {
		global.__requestUrlMock.mockResolvedValue(reply(''));
		const result = await extractor().extractTextFromImage(imageFile('a.png'));
		expect(result).toMatchObject({ success: false, failed: true });
	});

	it('marks a server error as failed and keeps the reason', async () => {
		global.__requestUrlMock.mockResolvedValue(reply('Model does not support images', 400));
		const result = await extractor().extractTextFromImage(imageFile('a.png'));
		expect(result.success).toBe(false);
		expect(result.failed).toBe(true);
		expect(result.error).toContain('Extraction failed');
	});

	it('detects a vision model from its answer about the test image', async () => {
		global.__requestUrlMock.mockResolvedValue(reply('A yellow smiley face on a white background.'));
		expect((await extractor().checkVisionCapabilities()).supportsVision).toBe(true);

		global.__requestUrlMock.mockResolvedValue(reply('I cannot see any image.'));
		expect((await extractor().checkVisionCapabilities()).supportsVision).toBe(false);
	});

	it('reads real images end to end into the search cache', async () => {
		global.__requestUrlMock.mockImplementation(async (req: { body: string }) => {
			const url: string = JSON.parse(req.body).messages.at(-1).content[1].image_url.url;
			return reply(url.startsWith('data:image/jpeg') ? 'Text:\nHAPPY SAD ANGRY\n\nDescription:\nA feelings chart with colored columns.' : 'I cannot see any image.');
		});
		const app = fakeApp();
		const cache = new ImageTextCache(app, 'plugin/image-text-cache.json');
		const llm = new LLMService({ apiEndpoint: 'http://localhost:1234/v1/chat/completions', model: 'gemma-vision' });
		const files = [imageFile('Journal/FeelingsChart.jpg'), imageFile('Journal/blank.png')];

		const first = await cache.process(files, new ImageTextExtractor(llm, app));
		expect(first).toEqual({ processed: 1, empty: 1, failed: 0, alreadyRead: 0 });
		expect(cache.getText({ path: 'Journal/FeelingsChart.jpg', mtime: 1, size: PNG_BYTES.byteLength } as any)).toContain('HAPPY');

		// A second run has nothing new to read, and says so rather than looking like a failure.
		const second = await cache.process(files, new ImageTextExtractor(llm, app));
		expect(second).toEqual({ processed: 0, empty: 0, failed: 0, alreadyRead: 2 });
		expect(imageResultMessage(second)).toBe('All 2 images are already read and described, so search can find them. Only new or changed images are read again.');
	});
});

describe('imageResultMessage', () => {
	it('summarises a run that read new images', () => {
		expect(imageResultMessage({ processed: 3, empty: 1, failed: 2, alreadyRead: 1 })).toBe(
			'Private Local AI read and described 3 images (1 gave nothing to index; 2 could not be read and will be tried again; 1 was already read).',
		);
		expect(imageResultMessage({ processed: 1, empty: 0, failed: 0, alreadyRead: 0 })).toBe('Private Local AI read and described 1 image.');
	});

	it('says when the vault has no images to read', () => {
		expect(imageResultMessage({ processed: 0, empty: 0, failed: 0, alreadyRead: 0 })).toContain('No images to read');
	});
});
