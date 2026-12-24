import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import { installFakeSpeech } from '@/shared/tests/fakeSpeech';

/**
 * A report is read by the AI voice on the user's machine, or by the browser's own
 * Vietnamese voice when that one does not answer. An English voice reading
 * Vietnamese cannot be understood, so the tab says it has no voice instead.
 */

const wav = () => new Response(new Blob(['RIFF']), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
const refused = () => new Response('{"error":"down"}', { status: 502 });

// A fresh copy per test: the module keeps one audio element and one queue per page.
const load = async () => import('@/modules/assistant/utils/vietnameseSpeech');

let requests: Array<{ url: string; init: RequestInit }>;
let answer: (init: RequestInit) => Promise<Response>;

beforeEach(() => {
  vi.resetModules();
  requests = [];
  answer = async () => wav();
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return answer(init);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('plays the AI voice audio and does not touch speechSynthesis', async () => {
  const heard = installFakeSpeech({ browserVoices: ['vi-VN'] });
  const { speakVietnamese } = await load();

  assert.equal(await speakVietnamese('Xong rồi.', null), 'spoken');
  assert.deepEqual(heard.events, ['play blob:1', 'end blob:1']);
  assert.deepEqual(heard.revoked, ['blob:1']);
  assert.equal(requests[0].url, '/api/voice/tts');
  assert.equal(requests[0].init.body, JSON.stringify({ text: 'Xong rồi.' }));
  assert.equal(new Headers(requests[0].init.headers).has('x-voice-tts-voice'), false);
});

test('sends the voice id as a header', async () => {
  installFakeSpeech();
  const { speakVietnamese } = await load();

  await speakVietnamese('Xong rồi.', 'truc-ly');
  assert.equal(new Headers(requests[0].init.headers).get('x-voice-tts-voice'), 'truc-ly');
});

test('falls back to a Vietnamese browser voice when the AI voice fails', async () => {
  for (const lang of ['vi-VN', 'vi_VN']) {
    vi.resetModules();
    answer = async () => refused();
    const heard = installFakeSpeech({ browserVoices: ['en-US', lang] });
    const { speakVietnamese } = await load();

    assert.equal(await speakVietnamese('Xong rồi.', null), 'spoken');
    assert.deepEqual(heard.events, [`browser ${lang}: Xong rồi.`]);
  }
});

test('falls back when the AI voice takes over 10 s', async () => {
  vi.useFakeTimers();
  const heard = installFakeSpeech({ browserVoices: ['vi-VN'] });
  answer = (init) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });
  const { speakVietnamese } = await load();

  const result = speakVietnamese('Xong rồi.', null);
  await vi.advanceTimersByTimeAsync(9_900);
  assert.deepEqual(heard.events, []);
  await vi.advanceTimersByTimeAsync(200);
  assert.equal(await result, 'spoken');
  assert.deepEqual(heard.events, ['browser vi-VN: Xong rồi.']);
});

test('falls back when the audio cannot be decoded', async () => {
  const heard = installFakeSpeech({ browserVoices: ['vi-VN'] });
  heard.audio.refuse = 'NotSupportedError';
  const { speakVietnamese } = await load();

  assert.equal(await speakVietnamese('Xong rồi.', null), 'spoken');
  assert.deepEqual(heard.events, ['browser vi-VN: Xong rồi.']);
});

test('waits for voiceschanged when the browser list is empty at first', async () => {
  vi.useFakeTimers();
  answer = async () => refused();
  const heard = installFakeSpeech();
  const { speakVietnamese } = await load();

  const result = speakVietnamese('Xong rồi.', null);
  await vi.advanceTimersByTimeAsync(500);
  heard.loadBrowserVoices(['vi-VN']);
  await vi.advanceTimersByTimeAsync(10);
  assert.equal(await result, 'spoken');
  assert.deepEqual(heard.events, ['browser vi-VN: Xong rồi.']);
});

test('with neither it reports no-voice and never uses an English voice', async () => {
  answer = async () => refused();
  const heard = installFakeSpeech({ browserVoices: ['en-US', 'en-GB'] });
  const { speakVietnamese } = await load();

  assert.equal(await speakVietnamese('Xong rồi.', null), 'no-voice');
  assert.deepEqual(heard.events, []);
});

test('a browser without speech synthesis reports no-voice', async () => {
  answer = async () => refused();
  installFakeSpeech();
  vi.stubGlobal('speechSynthesis', undefined);
  const { speakVietnamese } = await load();

  assert.equal(await speakVietnamese('Xong rồi.', null), 'no-voice');
});

test('a not-allowed error reports blocked', async () => {
  const heard = installFakeSpeech({ browserVoices: ['vi-VN'] });
  heard.audio.refuse = 'NotAllowedError';
  const { speakVietnamese } = await load();
  assert.equal(await speakVietnamese('Xong rồi.', null), 'blocked');

  vi.resetModules();
  answer = async () => refused();
  installFakeSpeech({ browserVoices: ['vi-VN'], synthesisError: 'not-allowed' });
  assert.equal(await (await load()).speakVietnamese('Xong rồi.', null), 'blocked');
});

test('two texts are read one after the other', async () => {
  const heard = installFakeSpeech();
  const { speakVietnamese } = await load();

  await Promise.all([speakVietnamese('Một.', null), speakVietnamese('Hai.', null)]);
  assert.deepEqual(heard.events, ['play blob:1', 'end blob:1', 'play blob:2', 'end blob:2']);
  assert.equal(heard.elements.length, 1);
});

test('a long report is asked for a few sentences at a time, the next part while one plays', async () => {
  const heard = installFakeSpeech();
  heard.audio.hold = true;
  const { speakVietnamese } = await load();
  const long = (name: string) => `${name} xong. Đã sửa lỗi gửi mail khi mất mạng và chạy lại toàn bộ test, tất cả đều qua.`;
  const text = [long('Một'), long('Hai'), long('Ba')].join(' ');

  const result = speakVietnamese(text, null);
  await vi.waitFor(() => assert.deepEqual(heard.events, ['play blob:1']));
  await vi.waitFor(() => assert.equal(requests.length, 2));
  for (const part of [2, 3]) {
    heard.elements[0].end();
    await vi.waitFor(() => assert.equal(heard.events.at(-1), `play blob:${part}`));
  }
  heard.elements[0].end();
  assert.equal(await result, 'spoken');

  const parts = requests.map((request) => (JSON.parse(String(request.init.body)) as { text: string }).text);
  assert.equal(parts.join(' '), text);
  assert.ok(parts.length === 3 && parts.every((part) => part.length < 120 && part.endsWith('.')), JSON.stringify(parts));
});

test('short sentences are read together, and a version number is not an end', async () => {
  installFakeSpeech();
  const { speakVietnamese } = await load();
  await speakVietnamese('A xong. Đã lên bản 1.37.14. B bị lỗi.', null);
  assert.deepEqual(requests.map((request) => request.init.body), [JSON.stringify({ text: 'A xong. Đã lên bản 1.37.14. B bị lỗi.' })]);
});

test('once the AI voice fails, the rest of that report stays with the browser voice', async () => {
  const heard = installFakeSpeech({ browserVoices: ['vi-VN'] });
  const { speakVietnamese } = await load();
  const sentence = 'Đã sửa lỗi gửi mail khi mất mạng và chạy lại toàn bộ test, tất cả đều qua hết rồi.';
  answer = async () => (requests.length === 1 ? wav() : refused());
  assert.equal(await speakVietnamese([sentence, sentence, sentence].join(' '), null), 'spoken');
  assert.deepEqual(heard.events, ['play blob:1', 'end blob:1', `browser vi-VN: ${sentence} ${sentence}`]);
  assert.equal(requests.length, 2);
});

test('a clip that never reports its end does not hold back the next one for good', async () => {
  vi.useFakeTimers();
  const heard = installFakeSpeech();
  heard.audio.hold = true;
  const { speakVietnamese } = await load();

  void speakVietnamese('Một.', null);
  void speakVietnamese('Hai.', null);
  await vi.advanceTimersByTimeAsync(60_000);
  assert.deepEqual(heard.events, ['play blob:1', 'play blob:2']);
});

test('stopping ends the current clip and drops the ones waiting', async () => {
  const heard = installFakeSpeech();
  heard.audio.hold = true;
  const { speakVietnamese, stopVietnameseSpeech } = await load();

  const first = speakVietnamese('Một.', null);
  const second = speakVietnamese('Hai.', null);
  await vi.waitFor(() => assert.deepEqual(heard.events, ['play blob:1']));
  stopVietnameseSpeech();
  await Promise.all([first, second]);
  assert.equal(heard.events.filter((event) => event.startsWith('play')).length, 1);

  heard.audio.hold = false;
  await speakVietnamese('Ba.', null);
  assert.equal(heard.events.at(-1), 'end blob:2');
});

test('unlocking plays silence once, on the element that reads the reports', async () => {
  const heard = installFakeSpeech();
  const { speakVietnamese, unlockVietnameseSpeech } = await load();

  assert.equal(await unlockVietnameseSpeech(), true);
  assert.equal(await unlockVietnameseSpeech(), true);
  await speakVietnamese('Xong rồi.', null);
  assert.deepEqual(heard.events, ['unlock', 'play blob:1', 'end blob:1']);
  assert.equal(heard.elements.length, 1);
});

test('unlocking reports a browser that refuses, and can be tried again', async () => {
  const heard = installFakeSpeech();
  heard.audio.refuse = 'NotAllowedError';
  const { unlockVietnameseSpeech } = await load();

  assert.equal(await unlockVietnameseSpeech(), false);
  heard.audio.refuse = null;
  assert.equal(await unlockVietnameseSpeech(), true);
});

test('a second tap while the first still unlocks does not undo it', async () => {
  installFakeSpeech();
  const { unlockVietnameseSpeech } = await load();
  assert.deepEqual(await Promise.all([unlockVietnameseSpeech(), unlockVietnameseSpeech()]), [true, true]);
});
