import { describe, expect, it, vi } from 'vitest';
import { LLMService } from '../src/services/LLMService';
import { LoggingUtility } from '../src/utils/LoggingUtility';

declare global {
  var __requestUrlMock: ReturnType<typeof vi.fn>;
}

/** Flatten a console argument the way devtools would show it, including error causes and nested objects. */
function serializeLogArg(value: unknown): string {
  if (value instanceof Error) {
    return [value.name, value.message, value.stack ?? '', serializeLogArg(value.cause)].join(' ');
  }
  if (typeof value === 'object' && value !== null) {
    return JSON.stringify(value);
  }
  return String(value);
}

describe('LLMService request contract', () => {
  it('sends model when configured and returns assistant text', async () => {
    global.__requestUrlMock.mockResolvedValue({
      status: 200,
      headers: {},
      text: '',
      json: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'ok'
            },
            finish_reason: 'stop'
          }
        ]
      }
    });

    const service = new LLMService({
      apiEndpoint: 'http://localhost:1234/v1/chat/completions',
      model: 'gemma-test'
    });

    const response = await service.sendMessage('hello');

    expect(response).toBe('ok');
    expect(global.__requestUrlMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(global.__requestUrlMock.mock.calls[0][0].body);
    expect(payload.model).toBe('gemma-test');
  });

  it('adds bearer authorization header when api key is configured', async () => {
    global.__requestUrlMock.mockResolvedValue({
      status: 200,
      headers: {},
      text: '',
      json: {
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'ok'
            },
            finish_reason: 'stop'
          }
        ]
      }
    });

    const service = new LLMService({
      apiEndpoint: 'http://localhost:1234/v1/chat/completions',
      apiKey: 'secret-key'
    });

    await service.sendMessage('hello');

    const requestArgs = global.__requestUrlMock.mock.calls[0][0];
    expect(requestArgs.headers.Authorization).toBe('Bearer secret-key');
  });

  it('does not log credentials or note content even with developer logging enabled', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    LoggingUtility.initialize();
    LoggingUtility.setDeveloperLoggingEnabled(true);
    const service = new LLMService({
      apiEndpoint: 'http://localhost:1234/v1/chat/completions',
      apiKey: 'private-test-key'
    });

    try {
      global.__requestUrlMock.mockResolvedValueOnce({
        status: 200,
        headers: { 'x-test': 'private-response-header' },
        text: '',
        json: { choices: [{ message: { role: 'assistant', content: 'private-response' }, finish_reason: 'stop' }] }
      });
      expect(await service.sendMessage('private-note-text')).toBe('private-response');
      expect(global.__requestUrlMock.mock.calls[0][0].headers.Authorization).toBe('Bearer private-test-key');

      global.__requestUrlMock.mockResolvedValueOnce({ status: 401, headers: {}, text: 'private-error-body' });
      await expect(service.sendMessage('private-note-text')).rejects.toThrow();

      // Transport errors can echo the request; neither the log nor the thrown error's cause may carry them.
      global.__requestUrlMock.mockRejectedValueOnce(new Error('net::ERR_FAILED private-transport-detail'));
      const thrown = await service.sendMessage('private-note-text').catch((e: unknown) => e);
      expect(thrown).toBeInstanceOf(Error);
      expect(serializeLogArg(thrown)).not.toContain('private-transport-detail');

      const logged = [...debug.mock.calls, ...error.mock.calls].flat().map(serializeLogArg).join(' ');
      for (const privateValue of ['private-test-key', 'private-note-text', 'private-response', 'private-response-header', 'private-error-body', 'private-transport-detail']) {
        expect(logged).not.toContain(privateValue);
      }
    } finally {
      LoggingUtility.setDeveloperLoggingEnabled(false);
      vi.restoreAllMocks();
    }
  });
});

describe('LLMService default chat model', () => {
  const service = () => new LLMService({ apiEndpoint: 'http://localhost:1234/v1/chat/completions' });

  it('prefers the model already loaded in LM Studio over the first one listed', async () => {
    global.__requestUrlMock.mockResolvedValue({
      status: 200,
      json: {
        models: [
          { type: 'llm', key: 'qwen/first-listed', loaded_instances: [] },
          { type: 'embedding', key: 'text-embedding-loaded', loaded_instances: [{ id: 'text-embedding-loaded' }] },
          { type: 'llm', key: 'google/gemma-loaded', loaded_instances: [{ id: 'google/gemma-loaded' }] }
        ]
      }
    });

    expect(await service().getDefaultChatModel()).toBe('google/gemma-loaded');
  });

  it('falls back to the first chat model when none is loaded', async () => {
    global.__requestUrlMock.mockResolvedValue({
      status: 200,
      json: {
        models: [
          { type: 'embedding', key: 'text-embedding-a', loaded_instances: [] },
          { type: 'llm', key: 'qwen/first-listed', loaded_instances: [] },
          { type: 'llm', key: 'google/gemma', loaded_instances: [] }
        ]
      }
    });

    expect(await service().getDefaultChatModel()).toBe('qwen/first-listed');
  });
});

describe('LLMService server status', () => {
  const service = (model?: string) => new LLMService({ apiEndpoint: 'http://localhost:1234/v1/chat/completions', model });
  const lmStudio = (models: object[]) => global.__requestUrlMock.mockResolvedValue({ status: 200, json: { models } });
  const llm = (key: string, sizeBytes: number, caps: object | null, loaded = false) => ({
    type: 'llm', key, size_bytes: sizeBytes, capabilities: caps, loaded_instances: loaded ? [{ id: key }] : []
  });

  it('is offline when nothing answers', async () => {
    global.__requestUrlMock.mockRejectedValue(new Error('net::ERR_CONNECTION_REFUSED'));
    expect(await service().getServerStatus()).toEqual({ state: 'offline' });
  });

  it('is unknown, not offline, when a server answers but cannot list models', async () => {
    global.__requestUrlMock.mockResolvedValue({ status: 404, json: { error: 'not found' } });
    expect(await service().getServerStatus()).toEqual({ state: 'unknown' });
    global.__requestUrlMock.mockRejectedValue(Object.assign(new Error('Request failed, status 404'), { status: 404 }));
    expect(await service().getServerStatus()).toEqual({ state: 'unknown' });
  });

  it('has no models when nothing or only embedding models are downloaded', async () => {
    lmStudio([]);
    expect(await service().getServerStatus()).toEqual({ state: 'no-models' });
    lmStudio([{ type: 'embedding', key: 'text-embedding-a', loaded_instances: [] }]);
    expect(await service('some/model').getServerStatus()).toEqual({ state: 'no-models' });
  });

  it('reports the loaded model and what it can do', async () => {
    lmStudio([
      llm('small/tools', 1, { vision: true, trained_for_tool_use: true }),
      llm('loaded/no-tools', 9, { vision: true, trained_for_tool_use: false }, true)
    ]);
    expect(await service().getServerStatus()).toEqual({
      state: 'ready',
      model: { id: 'loaded/no-tools', loaded: true, vision: true, toolUse: false }
    });
  });

  it('prefers a loaded model that can do what is needed', async () => {
    lmStudio([
      llm('loaded/text-only', 1, { vision: false, trained_for_tool_use: true }, true),
      llm('loaded/vision', 9, { vision: true, trained_for_tool_use: true }, true)
    ]);
    expect((await service().getServerStatus('vision') as any).model.id).toBe('loaded/vision');
    expect((await service().getServerStatus('tools') as any).model.id).toBe('loaded/text-only');
  });

  it('picks the smallest capable model when none is loaded', async () => {
    lmStudio([
      llm('big/tools', 40, { vision: true, trained_for_tool_use: true }),
      llm('tiny/no-tools', 1, { vision: false, trained_for_tool_use: false }),
      llm('small/tools', 5, { vision: true, trained_for_tool_use: true })
    ]);
    expect(await service().getServerStatus()).toEqual({
      state: 'ready',
      model: { id: 'small/tools', loaded: false, vision: true, toolUse: true }
    });
    expect(await service().getDefaultChatModel()).toBe('small/tools');
  });

  it('uses the configured model, with its capabilities when the server knows it', async () => {
    lmStudio([llm('a/tools', 1, { vision: true, trained_for_tool_use: true }, true), llm('b/no-tools', 2, { vision: false, trained_for_tool_use: false })]);
    expect((await service('b/no-tools').getServerStatus() as any).model).toEqual({ id: 'b/no-tools', loaded: false, vision: false, toolUse: false });
    expect((await service('not/listed').getServerStatus() as any).model).toEqual({ id: 'not/listed', loaded: false });
  });

  it('reports the context length a loaded model was loaded with', async () => {
    lmStudio([
      { type: 'llm', key: 'loaded/model', max_context_length: 262144, capabilities: { vision: false, trained_for_tool_use: true },
        loaded_instances: [{ id: 'loaded/model', config: { context_length: 16384 } }] },
      { type: 'llm', key: 'unloaded/model', max_context_length: 131072, capabilities: { vision: false, trained_for_tool_use: true }, loaded_instances: [] }
    ]);
    expect((await service().getServerStatus() as any).model).toMatchObject({ id: 'loaded/model', contextLength: 16384 });
    // An unloaded model's context depends on how LM Studio loads it, so it is left unknown.
    expect((await service('unloaded/model').getServerStatus() as any).model.contextLength).toBeUndefined();
  });

  it('leaves capabilities unknown for servers that do not report them', async () => {
    global.__requestUrlMock.mockResolvedValue({ status: 200, json: { data: [{ id: 'llama3' }] } });
    expect(await service().getServerStatus()).toEqual({
      state: 'ready',
      model: { id: 'llama3', loaded: false, vision: undefined, toolUse: undefined }
    });
  });
});

describe('LLMService.complete', () => {
  it('sends only the given messages, with the chosen model and no sampling settings', async () => {
    global.__requestUrlMock.mockReset();
    global.__requestUrlMock.mockResolvedValue({ status: 200, headers: {}, text: '', json: { choices: [{ message: { role: 'assistant', content: 'Garden plan' }, finish_reason: 'stop' }] } });
    const service = new LLMService({ apiEndpoint: 'http://localhost:1234/v1/chat/completions', model: 'qwen', systemPrompt: 'You are helpful' });
    expect(await service.complete([{ role: 'user', content: 'name this' }])).toBe('Garden plan');
    const body = JSON.parse(global.__requestUrlMock.mock.calls[0][0].body);
    expect(body).toEqual({ messages: [{ role: 'user', content: 'name this' }], stream: false, model: 'qwen' });
  });
});
