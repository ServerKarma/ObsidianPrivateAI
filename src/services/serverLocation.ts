/**
 * Whether the AI server is on this computer or the local network. Chats, and the notes the
 * agent reads, go to that server; a server anywhere else means they leave the user's network.
 * The plugin still talks to it (some people run their server elsewhere on purpose), but says so.
 */

/** Host names that only resolve on a local network. */
const LOCAL_NAME_SUFFIXES = ['.localhost', '.local', '.lan', '.home.arpa', '.internal'];

function isPrivateIPv4(host: string): boolean {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
	if (!m) return false;
	const [a, b] = [Number(m[1]), Number(m[2])];
	return a === 127 // this computer
		|| a === 10
		|| (a === 172 && b >= 16 && b <= 31)
		|| (a === 192 && b === 168)
		|| (a === 169 && b === 254); // link-local
}

function isPrivateIPv6(host: string): boolean {
	const h = host.replace(/^\[|\]$/g, '').toLowerCase();
	if (!h.includes(':')) return false;
	if (h === '::1') return true;
	// An IPv4 address written as IPv6, e.g. ::ffff:127.0.0.1 (the URL parser writes it in hex).
	const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
	if (mapped) {
		const hi = parseInt(mapped[1], 16);
		const lo = parseInt(mapped[2], 16);
		return isPrivateIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
	}
	const first = parseInt(h.split(':')[0] || '0', 16);
	return (first & 0xfe00) === 0xfc00 // unique local, fc00::/7
		|| (first & 0xffc0) === 0xfe80; // link-local, fe80::/10
}

/**
 * True when the endpoint's host is this computer or a private address or name on the local
 * network. Also true for an address that can't be read yet (still being typed), so no
 * warning flashes up for half-typed text.
 */
export function isLocalServer(endpoint: string): boolean {
	let host: string;
	try {
		host = new URL(endpoint.trim()).hostname.toLowerCase();
	} catch {
		return true;
	}
	if (!host) return true;
	if (host === 'localhost') return true;
	if (isPrivateIPv4(host) || isPrivateIPv6(host)) return true;
	if (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return false; // any other IP address
	// A name with no dots (e.g. "gaming-pc") is a computer on the local network.
	if (!host.includes('.')) return true;
	return LOCAL_NAME_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** The warning to show for this endpoint, or null when the server is local. */
export function remoteServerWarning(endpoint: string): string | null {
	if (isLocalServer(endpoint)) return null;
	let host = endpoint;
	try {
		host = new URL(endpoint.trim()).host;
	} catch {
		// Shown as typed.
	}
	return `${host} is not on this computer or your local network. Your questions, and the notes the AI reads to answer them, are sent to it.`;
}
