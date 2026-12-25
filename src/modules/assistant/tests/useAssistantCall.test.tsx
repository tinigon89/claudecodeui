import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

/** Whose turn it is in a call. The microphone and the speech-to-text backend are scripted. */

const actions = { enableAudio: vi.fn(), startCall: vi.fn(), endCall: vi.fn(), speakHere: vi.fn(), stopSpeaking: vi.fn() };
let assistant: Record<string, unknown>;
vi.mock('@/modules/assistant/context/AssistantProvider', () => ({ useAssistant: () => assistant }));

const mic = vi.hoisted(() => ({
  open: null as null | Error,
  waiting: null as null | { say: () => void; isAborted: () => boolean; hear: () => void },
  recordings: 0,
  closed: 0,
  lose: () => {},
}));
vi.mock('@/modules/assistant/utils/utteranceRecorder', () => ({
  openMicrophone: async (onLost: () => void) => {
    if (mic.open) throw mic.open;
    mic.lose = onLost;
    return {
      recordUtterance: (signal: AbortSignal, onSpeaking: () => void) => new Promise((resolve) => {
        mic.recordings += 1;
        signal.addEventListener('abort', () => resolve(null));
        mic.waiting = { say: () => resolve(new Blob(['x'], { type: 'audio/webm' })), isAborted: () => signal.aborted, hear: onSpeaking };
      }),
      close: () => { mic.closed += 1; },
    };
  },
}));
const transcript = vi.hoisted(() => ({ text: '', ok: true }));
vi.mock('@/shared/api', () => ({ transcribeVoice: async () => ({ ok: transcript.ok, status: 500, json: async () => ({ text: transcript.text }) }) }));

const { useAssistantCall } = await import('@/modules/assistant/hooks/useAssistantCall');

const setUp = (overrides: Record<string, unknown> = {}) => {
  assistant = { ...actions, connected: true, isSpeaking: false, repliesRead: 0, ...overrides };
  const view = renderHook(({ requestId }: { requestId: string | null }) => useAssistantCall(requestId), { initialProps: { requestId: null as string | null } });
  return {
    call: () => view.result.current,
    /** The provider's next state. */
    change: (next: Record<string, unknown>, requestId: string | null = null) => {
      assistant = { ...assistant, ...next };
      view.rerender({ requestId });
    },
    unmount: view.unmount,
  };
};
const start = (world: ReturnType<typeof setUp>) => act(() => world.call().start());
const say = async (text: string) => {
  transcript.text = text;
  await act(async () => { mic.waiting!.say(); });
};

beforeEach(() => {
  Object.values(actions).forEach((action) => action.mockClear());
  Object.assign(mic, { open: null, waiting: null, recordings: 0, closed: 0 });
  transcript.ok = true;
  vi.stubGlobal('navigator', { mediaDevices: {} });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

test('listens, sends what was said, waits for the answer to be read, and listens again', async () => {
  const world = setUp();
  await start(world);
  assert.equal(actions.enableAudio.mock.calls.length, 1);
  assert.equal(actions.startCall.mock.calls.length, 1);
  assert.equal(world.call().phase, 'listening');
  act(() => mic.waiting!.hear());
  assert.equal(world.call().phase, 'hearing');

  await say(' Tình hình thế nào? ');
  assert.equal(world.call().phase, 'thinking');
  assert.deepEqual(world.call().spokenMessage, { id: 1, text: 'Tình hình thế nào' });

  world.change({ isSpeaking: true });
  assert.equal(world.call().isSpeaking, true);
  world.change({ isSpeaking: false, repliesRead: 1 });
  assert.equal(world.call().phase, 'listening');
  await say('Tình hình thế nào');
  assert.equal(world.call().spokenMessage?.id, 2);
});

test('does not listen while the page talks', async () => {
  const world = setUp();
  await start(world);
  const before = mic.waiting!;
  world.change({ isSpeaking: true });
  assert.equal(before.isAborted(), true);
  assert.equal(mic.recordings, 1);
  world.change({ isSpeaking: false });
  assert.equal(mic.recordings, 2);
});

test('noise is not sent, and a failed transcription asks to say it again', async () => {
  const world = setUp();
  await start(world);
  await say('Hãy subscribe cho kênh Ghiền Mì Gõ');
  await say('');
  assert.equal(world.call().spokenMessage, null);
  assert.equal(world.call().phase, 'listening');
  assert.equal(mic.recordings, 3, 'it listens on');
  transcript.ok = false;
  await say('x');
  assert.match(world.call().problem ?? '', /nói lại/);
  assert.equal(world.call().phase, 'listening');
  transcript.ok = true;
  await say('Ừ');
  assert.equal(world.call().spokenMessage?.text, 'Ừ', 'a short yes is an answer');
  assert.equal(world.call().problem, null);
});

test('ends by voice, by button, by leaving the page and with the microphone', async () => {
  const world = setUp();
  await start(world);
  await say('Tạm biệt nhé.');
  assert.equal(world.call().phase, null);
  assert.equal(mic.closed, 1);
  assert.equal(actions.endCall.mock.calls.length, 1);
  assert.equal(world.call().spokenMessage, null);

  await start(world);
  act(() => world.call().stop());
  assert.equal(world.call().phase, null);
  await start(world);
  act(() => mic.lose());
  assert.match(world.call().problem ?? '', /Micro/);
  await start(world);
  world.unmount();
  assert.equal(mic.closed, 4);
});

test('the user can cut an answer short or stop waiting for it', async () => {
  const world = setUp();
  await start(world);
  await say('Kể hết đi');
  act(() => world.call().takeTurn());
  assert.equal(actions.stopSpeaking.mock.calls.length, 1);
  assert.equal(world.call().phase, 'listening');
});

test('a request for approval is announced once, and shown as what is being waited for', async () => {
  const world = setUp();
  await start(world);
  await say('Dọn thư mục');
  world.change({}, 'r1');
  world.change({}, 'r1');
  assert.deepEqual(actions.speakHere.mock.calls, [['Mình nghe đây.'], ['Có một việc cần bạn duyệt trên màn hình.']]);
  assert.equal(world.call().isWaitingForApproval, true);
});

test('a reconnection tells the server about the call again', async () => {
  const world = setUp();
  await start(world);
  world.change({ connected: false });
  world.change({ connected: true });
  assert.equal(actions.startCall.mock.calls.length, 2);
});

test('a refused microphone starts no call', async () => {
  mic.open = Object.assign(new Error('no'), { name: 'NotAllowedError' });
  const world = setUp();
  await start(world);
  assert.equal(world.call().phase, null);
  assert.match(world.call().problem ?? '', /chặn/);
  assert.equal(actions.startCall.mock.calls.length, 0);
});
