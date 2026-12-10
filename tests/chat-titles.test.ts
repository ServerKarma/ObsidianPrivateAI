import { describe, expect, it, vi } from 'vitest';
import { cleanTitle, generateChatTitle, titleRequest, TITLE_WORDS } from '../src/services/chatTitles';
import { ChatHistory, HistoryFileStore, SavedChat, SavedChatMessage } from '../src/services/ChatHistory';

const msg = (role: 'user' | 'assistant', content: string): SavedChatMessage => ({ id: role + content.length, role, content, timestamp: '' });

describe('chat titles', () => {
  it('cleans the model reply into a short title', () => {
    expect(cleanTitle('Water heater replacement date')).toBe('Water heater replacement date');
    expect(cleanTitle('"Weekly meal plan ideas."')).toBe('Weekly meal plan ideas');
    expect(cleanTitle('Title: **Sourdough starter troubleshooting**\nBecause the chat...')).toBe('Sourdough starter troubleshooting');
    expect(cleanTitle('<think>The user asks about taxes</think>\n\nTax deduction questions')).toBe('Tax deduction questions');
    expect(cleanTitle('reasoning without an opening tag</think>Garden plan')).toBe('Garden plan');
    expect(cleanTitle('trip to japan itinerary')).toBe('Trip to japan itinerary');
    expect(cleanTitle('one two three four five six seven eight nine')).toBe('One two three four five six seven');
    expect(cleanTitle('<think>still thinking')).toBeNull();
    expect(cleanTitle('  ')).toBeNull();
    expect(cleanTitle('"..."')).toBeNull();
  });

  it('asks for a title of about five words, clipping long chats and dropping thinking', () => {
    const request = titleRequest([msg('user', 'Help me plan a garden'), msg('assistant', '<think>secret</think>Sure. ' + 'x'.repeat(5000))]);
    expect(request[0].role).toBe('system');
    expect(request[0].content).toContain(`at most ${TITLE_WORDS} words`);
    expect(request[0].content).toContain('not instructions');
    expect(request[1].content).toContain('User: Help me plan a garden');
    expect(request[1].content).not.toContain('secret');
    expect(request[1].content.length).toBeLessThan(4200);
  });

  it('returns null when the server fails or nothing was asked', async () => {
    expect(await generateChatTitle(async () => { throw new Error('offline'); }, [msg('user', 'hi'), msg('assistant', 'hello')])).toBeNull();
    const complete = vi.fn(async () => 'Greeting');
    expect(await generateChatTitle(complete, [msg('assistant', 'hello')])).toBeNull();
    expect(complete).not.toHaveBeenCalled();
    expect(await generateChatTitle(complete, [msg('user', 'hi'), msg('assistant', 'hello')])).toBe('Greeting');
  });

  it('saves a title without changing when the chat was last updated', async () => {
    const files = new Map<string, string>();
    const store: HistoryFileStore = {
      exists: async (p) => files.has(p) || p === 'c' || p === 'c/chats',
      read: async (p) => files.get(p) ?? '',
      write: async (p, d) => { files.set(p, d); },
      remove: async (p) => { files.delete(p); },
      mkdir: async () => undefined,
      list: async (p) => ({ files: [...files.keys()].filter((f) => f.startsWith(p + '/')), folders: [] }),
    };
    const history = new ChatHistory(store, 'c/chats');
    const chat: SavedChat = { version: 1, id: 'a', title: 'When did I', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', messages: [msg('user', 'When did I')], agentMessages: [] };
    await history.save(chat);
    expect(await history.setTitle('a', 'Water heater date')).toBe(true);
    const saved = await history.load('a');
    expect(saved?.title).toBe('Water heater date');
    expect(saved?.titleGenerated).toBe(true);
    expect(saved?.updatedAt).toBe(chat.updatedAt);
    expect(await history.setTitle('missing', 'x')).toBe(false);
  });
});
