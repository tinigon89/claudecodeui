import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

import { installFakeSpeech } from '@/shared/tests/fakeSpeech';

/** Read-aloud keeps the audio it made, and must not replay it in a voice the user has since replaced. */

let requests: number;

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  requests = 0;
  vi.stubGlobal('fetch', async () => {
    requests += 1;
    return new Response(new Blob(['RIFF']), { status: 200 });
  });
});

afterEach(() => vi.unstubAllGlobals());

const load = async () => {
  const { voicePlayer, voiceId } = await import('@/modules/chat/utils/voicePlayer');
  const { setAssistantVoice } = await import('@/shared/voiceConfig');
  const state = () => voicePlayer.getSnapshot(voiceId('Xin chào')).state;
  const press = async (expected: string) => {
    voicePlayer.toggle('Xin chào');
    await vi.waitFor(() => assert.equal(state(), expected));
  };
  return { press, setAssistantVoice };
};

test('audio is made once per voice', async () => {
  const heard = installFakeSpeech();
  heard.audio.hold = true;
  const { press, setAssistantVoice } = await load();

  setAssistantVoice('hai-dang');
  await press('playing');
  await press('idle');
  await press('playing');
  await press('idle');
  assert.equal(requests, 1);

  setAssistantVoice('truc-ly');
  await press('playing');
  assert.equal(requests, 2);
});

test('a message being read can still be stopped after the voice changed', async () => {
  const heard = installFakeSpeech();
  heard.audio.hold = true;
  const { press, setAssistantVoice } = await load();

  setAssistantVoice('hai-dang');
  await press('playing');
  setAssistantVoice('truc-ly');
  await press('idle');
  assert.equal(requests, 1);
});
