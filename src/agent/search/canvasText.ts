/**
 * Searchable text of an Obsidian Canvas (.canvas, JSON Canvas format): the words on its cards, the
 * notes and files its cards point to, its links, group names and the labels on its arrows. The
 * JSON layout (ids, coordinates, colours) is left out so search and grep only see what the user wrote.
 */

interface CanvasNode {
	id?: unknown;
	type?: unknown;
	text?: unknown;
	file?: unknown;
	subpath?: unknown;
	url?: unknown;
	label?: unknown;
	x?: unknown;
	y?: unknown;
}

interface CanvasEdge {
	fromNode?: unknown;
	toNode?: unknown;
	label?: unknown;
}

const MAX_EDGE_END = 60;

function str(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

function coord(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** A short name for a card, used when an arrow's label says what it connects. */
function shortName(node: CanvasNode): string {
	const name = str(node.label) || str(node.file) || str(node.url) || str(node.text).split('\n')[0] || 'card';
	return name.length > MAX_EDGE_END ? name.slice(0, MAX_EDGE_END) + '…' : name;
}

/**
 * The text of a canvas, one card per paragraph in reading order (top to bottom, then left to right).
 * Returns '' for a canvas that is empty or not valid JSON.
 */
export function canvasToText(json: string): string {
	let data: { nodes?: unknown; edges?: unknown };
	try {
		data = JSON.parse(json) as { nodes?: unknown; edges?: unknown };
	} catch {
		return '';
	}
	if (!data || typeof data !== 'object') return '';
	const nodes = (Array.isArray(data.nodes) ? data.nodes : []).filter(
		(n): n is CanvasNode => !!n && typeof n === 'object',
	);
	const edges = (Array.isArray(data.edges) ? data.edges : []).filter(
		(e): e is CanvasEdge => !!e && typeof e === 'object',
	);

	const byId = new Map<string, CanvasNode>();
	for (const n of nodes) if (typeof n.id === 'string') byId.set(n.id, n);

	const ordered = [...nodes].sort((a, b) => coord(a.y) - coord(b.y) || coord(a.x) - coord(b.x));
	const blocks: string[] = [];
	for (const node of ordered) {
		switch (node.type) {
			case 'text': {
				const text = str(node.text);
				if (text) blocks.push(text);
				break;
			}
			case 'file': {
				const file = str(node.file);
				if (file) blocks.push(`Card showing ${file}${str(node.subpath)}`);
				break;
			}
			case 'link': {
				const url = str(node.url);
				if (url) blocks.push(`Link: ${url}`);
				break;
			}
			case 'group': {
				const label = str(node.label);
				if (label) blocks.push(`Group: ${label}`);
				break;
			}
		}
	}
	for (const edge of edges) {
		const label = str(edge.label);
		if (!label) continue;
		const from = typeof edge.fromNode === 'string' ? byId.get(edge.fromNode) : undefined;
		const to = typeof edge.toNode === 'string' ? byId.get(edge.toNode) : undefined;
		blocks.push(from && to ? `Arrow "${label}" from "${shortName(from)}" to "${shortName(to)}"` : `Arrow "${label}"`);
	}
	return blocks.join('\n\n');
}
