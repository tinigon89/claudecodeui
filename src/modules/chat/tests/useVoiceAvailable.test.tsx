import assert from 'node:assert/strict';

import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

/** The microphone and read-aloud can come from different backends, so each asks for its own. */

const preferences = { voiceEnabled: true };
vi.mock('@/shared/context/UiPreferencesContext', () => ({ useUiPreferences: () => preferences }));

const { useVoiceAvailable } = await import('@/modules/chat/hooks/useVoiceAvailable');

let health: Record<string, boolean>;
beforeEach(() => {
  localStorage.clear();
  preferences.voiceEnabled = true;
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(health), { status: 200 }));
});
afterEach(() => vi.unstubAllGlobals());

const useBoth = () => [useVoiceAvailable('transcription'), useVoiceAvailable('speech')];

test('a speech backend alone enables read-aloud but not the microphone', async () => {
  health = { configured: false, transcription: false, speech: true };
  const { result } = renderHook(useBoth);
  await waitFor(() => assert.deepEqual(result.current, [false, true]));
});

test('one backend for both enables both, unless voice is turned off', async () => {
  health = { configured: true, transcription: true, speech: true };
  const { result, unmount } = renderHook(useBoth);
  await waitFor(() => assert.deepEqual(result.current, [true, true]));
  unmount();

  preferences.voiceEnabled = false;
  assert.deepEqual(renderHook(useBoth).result.current, [false, false]);
});

test('a backend set in this browser serves both without asking the server', async () => {
  health = { configured: false, transcription: false, speech: false };
  localStorage.setItem('voiceConfig', JSON.stringify({ baseUrl: 'https://voice.example/v1' }));
  const { result } = renderHook(useBoth);
  await waitFor(() => assert.deepEqual(result.current, [true, true]));
});
