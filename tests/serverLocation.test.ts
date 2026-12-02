import { describe, expect, it } from 'vitest';
import { isLocalServer, remoteServerWarning } from '../src/services/serverLocation';

const url = (host: string) => `http://${host}/v1/chat/completions`;

describe('isLocalServer', () => {
	it.each([
		'localhost:1234',
		'127.0.0.1:1234',
		'127.5.6.7',
		'[::1]:11434',
		'[::ffff:127.0.0.1]',
		'10.0.0.5:8080',
		'172.16.0.2',
		'172.31.255.255',
		'192.168.1.20:1234',
		'169.254.10.10',
		'[fd12:3456::1]',
		'[fe80::1]',
		'gaming-pc:1234',
		'studio.local:1234',
		'nas.lan',
		'box.home.arpa',
		'api.localhost',
		'llm.internal',
	])('treats %s as local', (host) => {
		expect(isLocalServer(url(host))).toBe(true);
		expect(remoteServerWarning(url(host))).toBeNull();
	});

	it.each([
		'api.openai.com',
		'example.com:1234',
		'8.8.8.8',
		'172.32.0.1',
		'192.169.1.1',
		'[2001:4860:4860::8888]',
		'[::ffff:8.8.8.8]',
		'my-llm.example.org',
	])('warns for %s', (host) => {
		expect(isLocalServer(url(host))).toBe(false);
		expect(remoteServerWarning(url(host))).toContain('is not on this computer or your local network');
	});

	it('names the host in the warning', () => {
		expect(remoteServerWarning('https://llm.example.com:8443/v1/chat/completions')).toMatch(/^llm\.example\.com:8443 is not/);
	});

	it('does not warn for text that is not a URL yet', () => {
		expect(remoteServerWarning('')).toBeNull();
		expect(remoteServerWarning('http://')).toBeNull();
		expect(remoteServerWarning('localh')).toBeNull();
	});
});
