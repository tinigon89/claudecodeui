import assert from 'node:assert/strict';
import test from 'node:test';

import { createVoiceService } from '../voice.service.js';

const defaults = {
  baseUrl: 'https://voice.example/v1',
  apiKey: 'server-key',
  sttModel: 'whisper-1',
  ttsModel: 'tts-1',
  ttsVoice: 'alloy',
};

test('reports whether the server-controlled backend is configured', () => {
  const service = createVoiceService({
    defaults: { ...defaults, baseUrl: '' },
    timeoutMs: 1_000,
    fetchBackend: async () => {
      throw new Error('fetch should not run');
    },
  });

  assert.deepEqual(service.getHealth(), { configured: false, transcription: false, speech: false });
});

test('a speech backend alone makes speech available, and not transcription', () => {
  const health = (baseUrl: string, ttsBaseUrl?: string) => createVoiceService({
    defaults: { ...defaults, baseUrl, ttsBaseUrl },
    timeoutMs: 1_000,
    fetchBackend: async () => { throw new Error('fetch should not run'); },
  }).getHealth();

  assert.deepEqual(health('', 'http://127.0.0.1:8766/v1'), { configured: false, transcription: false, speech: true });
  assert.deepEqual(health('https://voice.example/v1'), { configured: true, transcription: true, speech: true });
});

test('a backend failure is told in words, not as JSON', async () => {
  const errorFor = async (body: string) => {
    const result = await createVoiceService({
      defaults,
      timeoutMs: 1_000,
      fetchBackend: async () => new Response(body, { status: 400 }),
    }).synthesizeSpeech({ text: 'Read this', overrides: {} });
    return result.ok ? null : result.error;
  };

  assert.equal(await errorFor('{"error":"unknown voice"}'), 'unknown voice');
  assert.equal(await errorFor('{"error":{"message":"Input too long","code":"x"}}'), 'Input too long');
  assert.equal(await errorFor('plain text'), 'plain text');
  assert.equal(await errorFor('{"detail":"other shape"}'), '{"detail":"other shape"}');
  assert.equal(await errorFor(''), 'voice backend error');
});

test('transcribes with injected fetch and request-level credential/model overrides', async () => {
  let requestedUrl = '';
  let requestedOptions: RequestInit | undefined;
  const service = createVoiceService({
    defaults,
    timeoutMs: 1_000,
    fetchBackend: async (url, options) => {
      requestedUrl = url;
      requestedOptions = options;
      return new Response(JSON.stringify({ text: 'hello' }), { status: 200 });
    },
  });

  const result = await service.transcribe({
    audio: {
      bytes: Buffer.from('audio'),
      mimeType: 'audio/webm',
      fileName: 'recording.webm',
    },
    overrides: { apiKey: 'request-key', sttModel: 'custom-whisper' },
  });

  assert.deepEqual(result, { ok: true, value: { text: 'hello' } });
  assert.equal(requestedUrl, 'https://voice.example/v1/audio/transcriptions');
  assert.ok(requestedOptions, 'fetchBackend should receive request options');
  assert.equal((requestedOptions.headers as Record<string, string>).Authorization, 'Bearer request-key');
  assert.equal((requestedOptions.body as FormData).get('model'), 'custom-whisper');
});

test('speech goes to the speech backend and transcription to the other one', async () => {
  const requests: Array<{ url: string; authorization?: string; voice?: string }> = [];
  const service = createVoiceService({
    defaults: { ...defaults, ttsBaseUrl: 'http://127.0.0.1:8766/v1' },
    readChosenVoice: () => 'mai-anh',
    timeoutMs: 1_000,
    fetchBackend: async (url, options) => {
      const voice = typeof options.body === 'string' ? JSON.parse(options.body).voice as string : undefined;
      requests.push({ url, authorization: (options.headers as Record<string, string>).Authorization, voice });
      return new Response('{"text":"chào"}', { status: 200 });
    },
  });

  await service.synthesizeSpeech({ text: 'Chào', overrides: {} });
  await service.synthesizeSpeech({ text: 'Chào', overrides: { ttsVoice: 'truc-ly' } });
  await service.transcribe({ audio: { bytes: Buffer.from('a'), mimeType: 'audio/webm', fileName: 'a.webm' }, overrides: {} });

  assert.deepEqual(requests, [
    // The key belongs to the other backend and is not handed to this one.
    { url: 'http://127.0.0.1:8766/v1/audio/speech', authorization: undefined, voice: 'mai-anh' },
    { url: 'http://127.0.0.1:8766/v1/audio/speech', authorization: undefined, voice: 'truc-ly' },
    { url: 'https://voice.example/v1/audio/transcriptions', authorization: 'Bearer server-key', voice: undefined },
  ]);
});

test('without VOICE_TTS_API_BASE_URL both use VOICE_API_BASE_URL', async () => {
  const requests: Array<[string, unknown]> = [];
  const service = createVoiceService({
    defaults: { ...defaults, ttsBaseUrl: '' },
    // The assistant's voice names mean nothing to another backend.
    readChosenVoice: () => 'mai-anh',
    timeoutMs: 1_000,
    fetchBackend: async (url, options) => {
      requests.push([url, JSON.parse(String(options.body)).voice]);
      return new Response('audio', { status: 200 });
    },
  });
  await service.synthesizeSpeech({ text: 'Read this', overrides: {} });
  assert.deepEqual(requests, [['https://voice.example/v1/audio/speech', 'alloy']]);
});

test('forwards the explicit TTS format and maps backend authentication failures', async () => {
  let requestBody = '';
  const service = createVoiceService({
    defaults,
    timeoutMs: 1_000,
    fetchBackend: async (_url, options) => {
      requestBody = String(options.body);
      return new Response('unauthorized', { status: 401 });
    },
  });

  const result = await service.synthesizeSpeech({
    text: 'Read this',
    overrides: { ttsFormat: 'wav' },
  });

  assert.deepEqual(JSON.parse(requestBody), {
    model: 'tts-1',
    voice: 'alloy',
    input: 'Read this',
    response_format: 'wav',
  });
  assert.deepEqual(result, {
    ok: false,
    status: 502,
    error: 'Voice backend rejected the request (check the API key).',
  });
});

test('blocks link-local metadata destinations before calling the fetch adapter', async () => {
  let fetchCalls = 0;
  const service = createVoiceService({
    defaults: { ...defaults, baseUrl: 'http://169.254.169.254/latest' },
    timeoutMs: 1_000,
    fetchBackend: async () => {
      fetchCalls += 1;
      return new Response();
    },
  });

  const result = await service.synthesizeSpeech({ text: 'hello', overrides: {} });

  assert.deepEqual(result, { ok: false, status: 400, error: 'Invalid voice backend URL.' });
  assert.equal(fetchCalls, 0);
});
