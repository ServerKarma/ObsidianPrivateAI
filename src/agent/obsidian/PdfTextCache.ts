import { App, TFile, loadPdfJs } from 'obsidian';
import { PdfTextProvider } from '../search/VaultSearch';
import { VaultFileInfo, isPdf, vaultPathOrNull } from '../vault/VaultPort';

interface CacheEntry {
	mtime: number;
	size: number;
	text: string;
}

const CACHE_VERSION = 1;

interface CacheFile {
	version: number;
	entries: Record<string, CacheEntry>;
}

/** Bigger PDFs are skipped: reading one means holding it in memory. */
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const MAX_PAGES = 2000;
const MAX_TEXT_CHARS = 2_000_000;

/** The parts of the PDF.js API (bundled with Obsidian) used here. */
interface PdfTextItem {
	str?: string;
	hasEOL?: boolean;
}
interface PdfPage {
	getTextContent(): Promise<{ items: PdfTextItem[] }>;
	cleanup?(): void;
}
interface PdfDocument {
	numPages: number;
	getPage(n: number): Promise<PdfPage>;
	destroy(): Promise<void>;
}
interface PdfJs {
	getDocument(params: Record<string, unknown>): { promise: Promise<PdfDocument> };
}

/** The text of one PDF page from PDF.js text items, keeping the PDF's own line breaks. */
export function pageText(items: PdfTextItem[]): string {
	return items
		.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : ''))
		.join('')
		.replace(/[ \t]+\n/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

/**
 * Text read out of the PDFs in the vault, with Obsidian's own PDF.js, on this device: nothing is sent
 * anywhere and no model is needed. Kept in one JSON file in the plugin folder, keyed by path and
 * invalidated by mtime/size, so each PDF is read once. Scanned PDFs without a text layer have no text.
 */
export class PdfTextCache implements PdfTextProvider {
	private entries: Record<string, CacheEntry> = {};
	private inFlight = new Map<string, Promise<string>>();
	private saveTimer: number | null = null;
	private dirty = false;
	private pdfjs: Promise<PdfJs> | null = null;

	constructor(private readonly app: App, private readonly filePath: string) {}

	async load(): Promise<void> {
		try {
			if (await this.app.vault.adapter.exists(this.filePath)) {
				const parsed = JSON.parse(await this.app.vault.adapter.read(this.filePath)) as CacheFile;
				this.entries = parsed?.version === CACHE_VERSION ? parsed.entries ?? {} : {};
			}
		} catch {
			this.entries = {};
		}
	}

	/** How many PDFs have text that search can find. */
	get withTextCount(): number {
		return Object.values(this.entries).filter((e) => !!e.text).length;
	}

	async getText(file: VaultFileInfo): Promise<string | undefined> {
		if (!isPdf(file) || vaultPathOrNull(file.path) !== file.path) return undefined;
		const entry = this.entries[file.path];
		if (entry && entry.mtime === file.mtime && entry.size === file.size) return entry.text || undefined;
		let pending = this.inFlight.get(file.path);
		if (!pending) {
			pending = this.read(file).finally(() => this.inFlight.delete(file.path));
			this.inFlight.set(file.path, pending);
		}
		return (await pending) || undefined;
	}

	private async read(info: VaultFileInfo): Promise<string> {
		const file = this.app.vault.getFileByPath(info.path);
		if (!(file instanceof TFile) || file.path !== info.path) return '';
		let text = '';
		if (file.stat.size <= MAX_PDF_BYTES) {
			try {
				text = await this.extract(file);
			} catch {
				// Encrypted or damaged PDF: recorded as having no text, so it isn't retried until it changes.
				text = '';
			}
		}
		this.entries[file.path] = { mtime: file.stat.mtime, size: file.stat.size, text };
		this.scheduleSave();
		return text;
	}

	private async extract(file: TFile): Promise<string> {
		if (!this.pdfjs) this.pdfjs = loadPdfJs() as Promise<PdfJs>;
		const pdfjs = await this.pdfjs;
		const data = new Uint8Array(await this.app.vault.readBinary(file));
		const doc = await pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, stopAtErrors: false }).promise;
		try {
			const pages: string[] = [];
			let chars = 0;
			const count = Math.min(doc.numPages, MAX_PAGES);
			for (let n = 1; n <= count && chars < MAX_TEXT_CHARS; n++) {
				const page = await doc.getPage(n);
				const text = pageText((await page.getTextContent()).items);
				page.cleanup?.();
				if (!text) continue;
				pages.push(`[Page ${n}]\n${text}`);
				chars += text.length;
			}
			const all = pages.join('\n\n');
			return all.length > MAX_TEXT_CHARS ? all.slice(0, MAX_TEXT_CHARS) : all;
		} finally {
			await doc.destroy().catch(() => undefined);
		}
	}

	/** Drops entries for PDFs that no longer exist. */
	prune(existing: Set<string>): void {
		let changed = false;
		for (const path of Object.keys(this.entries)) {
			if (!existing.has(path)) {
				delete this.entries[path];
				changed = true;
			}
		}
		if (changed) this.scheduleSave();
	}

	private scheduleSave(): void {
		this.dirty = true;
		if (this.saveTimer !== null) return;
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.save();
		}, 2000);
	}

	async save(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		if (!this.dirty) return;
		this.dirty = false;
		const data: CacheFile = { version: CACHE_VERSION, entries: this.entries };
		await this.app.vault.adapter.write(this.filePath, JSON.stringify(data));
	}
}
