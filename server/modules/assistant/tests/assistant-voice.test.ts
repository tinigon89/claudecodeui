import assert from 'node:assert/strict';
import test from 'node:test';

import { createAssistantVoice } from '@/modules/assistant/services/assistant-voice.service.js';

const VOICES = { voices: [
  { id: 'hai-dang', name: 'Hải Đăng', description: 'Nam · Bắc', isDefault: true },
  { id: 'mai-anh', name: 'Mai Anh', description: 'Nữ · Bắc · tin tức', isDefault: false },
] };

function createWorld(options: { executable?: string | null } = {}) {
  const config = new Map<string, string>();
  const processes: Array<{ exit: () => void; killed: boolean }> = [];
  const asked: string[] = [];
  let answers = false;
  let clock = 0;
  const voice = createAssistantVoice({
    executable: options.executable === undefined ? 'voice-server.exe' : options.executable,
    baseUrl: 'http://127.0.0.1:8766/v1',
    spawn: (executable) => {
      assert.equal(executable, 'voice-server.exe');
      let onExit = () => {};
      const child = { killed: false, exit: () => { answers = false; onExit(); } };
      processes.push(child);
      return { onExit: (listener) => { onExit = listener; }, kill: () => { child.killed = true; child.exit(); } };
    },
    fetchJson: async (url) => {
      asked.push(url);
      if (!answers) throw new Error('ECONNREFUSED');
      return VOICES;
    },
    config: { get: (key) => config.get(key) ?? null, set: (key, value) => { config.set(key, value); } },
    now: () => clock,
  });
  const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };
  return {
    voice, processes, asked, config, settle,
    setAnswers: (value: boolean) => { answers = value; },
    advance: (ms: number) => { clock += ms; },
  };
}

test('starts the voice server once', async () => {
  const world = createWorld();
  world.voice.start();
  world.voice.start();
  await world.settle();
  world.voice.start();
  await world.settle();
  assert.equal(world.processes.length, 1);
});

test('does not start a second one when one already answers', async () => {
  const world = createWorld();
  world.setAnswers(true);
  world.voice.start();
  await world.settle();
  assert.equal(world.processes.length, 0);
});

test('a voice server left over from before is replaced once it stops answering', async () => {
  const world = createWorld();
  world.setAnswers(true);
  world.voice.start();
  await world.settle();
  world.setAnswers(false);
  assert.deepEqual(await world.voice.listVoices(), []);
  await world.settle();
  assert.equal(world.processes.length, 1);
});

test('without an executable nothing is started', async () => {
  const world = createWorld({ executable: null });
  world.voice.start();
  await world.voice.listVoices();
  await world.settle();
  assert.equal(world.processes.length, 0);
});

test('restarts it after an exit, at most three times in ten minutes', async () => {
  const world = createWorld();
  world.voice.start();
  await world.settle();
  for (let i = 0; i < 6; i += 1) {
    world.processes.at(-1)!.exit();
    await world.settle();
  }
  assert.equal(world.processes.length, 4, 'the first start and three restarts');
  await world.voice.listVoices();
  await world.settle();
  assert.equal(world.processes.length, 4);
  world.advance(10 * 60 * 1000 + 1);
  await world.voice.listVoices();
  await world.settle();
  assert.equal(world.processes.length, 5, 'and it is tried again later');
});

test('stop() kills only the process it started, and it stays stopped', async () => {
  const world = createWorld();
  world.voice.start();
  await world.settle();
  world.voice.stop();
  await world.settle();
  assert.deepEqual(world.processes.map((child) => child.killed), [true]);

  const other = createWorld();
  other.setAnswers(true);
  other.voice.start();
  await other.settle();
  other.voice.stop();
  assert.equal(other.processes.length, 0);
});

test('an unreachable or strange server gives an empty voice list, not an error', async () => {
  const world = createWorld();
  assert.deepEqual(await world.voice.listVoices(), []);
  const strange = createAssistantVoice({
    executable: null, baseUrl: 'http://x/v1', spawn: () => { throw new Error('unused'); },
    fetchJson: async () => ({ voices: [{ id: 5 }, null, { id: 'ok', name: 'Ổn', description: 'Nam', isDefault: true, extra: 1 }] }),
    config: { get: () => null, set: () => {} }, now: () => 0,
  });
  assert.deepEqual(await strange.listVoices(), [{ id: 'ok', name: 'Ổn', description: 'Nam', isDefault: true }]);
});

test('select stores a known voice and refuses an unknown one', async () => {
  const world = createWorld();
  world.setAnswers(true);
  assert.equal(world.voice.current(), null);
  assert.equal(await world.voice.select('mai-anh'), true);
  assert.equal(await world.voice.select('alloy'), false);
  assert.equal(world.voice.current(), 'mai-anh');
});
