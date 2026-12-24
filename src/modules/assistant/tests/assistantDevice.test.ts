import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

/** One browser is one device: its id must survive reloads, on plain http and in private windows too. */

const load = async () => import('@/modules/assistant/utils/assistantDevice');

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

afterEach(() => vi.unstubAllGlobals());

test('creates and keeps an id when crypto.randomUUID is missing', async () => {
  const real = globalThis.crypto;
  vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });

  const id = (await load()).getAssistantDeviceId();
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(localStorage.getItem('assistantDeviceId'), id);

  vi.resetModules();
  assert.equal((await load()).getAssistantDeviceId(), id);
});

test('works when localStorage throws', async () => {
  const refuse = () => {
    throw new Error('denied');
  };
  vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse });

  const device = await load();
  const id = device.getAssistantDeviceId();
  assert.ok(id);
  assert.equal(device.getAssistantDeviceId(), id);
  assert.equal(device.wasAssistantAudioEnabled(), false);
  device.rememberAssistantAudioEnabled();
});

test('names a phone and a computer', async () => {
  const { getDefaultDeviceName } = await load();
  const agent = vi.spyOn(navigator, 'userAgent', 'get');

  agent.mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0');
  assert.equal(getDefaultDeviceName(), 'Máy tính');
  agent.mockReturnValue('Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36');
  assert.equal(getDefaultDeviceName(), 'Điện thoại');
  agent.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');
  assert.equal(getDefaultDeviceName(), 'Điện thoại');
});
