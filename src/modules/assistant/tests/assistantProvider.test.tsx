import assert from 'node:assert/strict';

import { act, fireEvent, render } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { AssistantState } from '@/shared/types';

/**
 * The provider keeps one socket to the assistant for the whole workspace, tells the
 * server what this tab shows and whether it may play sound, and reads aloud what
 * the server hands it.
 */

const AUTH = { user: { id: 1 }, token: 'token', isLoading: false };
const account = vi.hoisted(() => ({ isMember: false }));
vi.mock('@/modules/auth', () => ({ useAuth: () => AUTH, useIsMember: () => account.isMember }));

const speech = {
  speakVietnamese: vi.fn(async (_text: string, _voice: string | null): Promise<string> => 'spoken'),
  stopVietnameseSpeech: vi.fn(),
  unlockVietnameseSpeech: vi.fn(async () => true),
};
vi.mock('@/modules/assistant/utils/vietnameseSpeech', () => speech);

const setAssistantVoiceActive = vi.fn();
vi.mock('@/shared/spokenSessionNames', () => ({ setAssistantVoiceActive }));

const { voiceConfigSignature } = await import('@/shared/api');

const { AssistantProvider, useAssistant } = await import('@/modules/assistant/context/AssistantProvider');

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.readyState = 3;
  }

  serverOpens() {
    this.readyState = FakeWebSocket.OPEN;
    act(() => this.onopen?.());
  }

  serverDrops(code = 1006) {
    this.readyState = 3;
    act(() => this.onclose?.({ code }));
  }

  async serverSends(frame: unknown) {
    await act(async () => this.onmessage?.({ data: JSON.stringify(frame) }));
  }
}

let assistant: ReturnType<typeof useAssistant>;
const Probe = () => {
  const value = useAssistant();
  useLayoutEffect(() => {
    assistant = value;
  });
  return null;
};
const tree = (openSessionId: string | null, isPageOpen = false) => (
  <AssistantProvider openSessionId={openSessionId} isPageOpen={isPageOpen}><Probe /></AssistantProvider>
);
const socket = () => FakeWebSocket.instances.at(-1) as FakeWebSocket;
const presences = () => socket().sent.filter((message) => message.type === 'presence');

const stateWith = (overrides: Partial<AssistantState> = {}): AssistantState => ({
  board: { waiting: [], running: [], finished: [], failed: [] },
  devices: [],
  voiceEnabled: true,
  chats: [],
  remembered: [],
  voices: [],
  voice: null,
  ...overrides,
});

beforeEach(() => {
  account.isMember = false;
  localStorage.clear();
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  for (const mock of [...Object.values(speech), setAssistantVoiceActive]) {
    mock.mockClear();
  }
  speech.speakVietnamese.mockImplementation(async () => 'spoken');
  speech.unlockVietnameseSpeech.mockImplementation(async () => true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('sends presence on open, and again on focus, visibility and session change', () => {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const view = render(tree(null));
  assert.equal(socket().url, `ws://${window.location.host}/assistant-ws?token=token`);
  socket().serverOpens();
  assert.equal(assistant.connected, true);
  assert.deepEqual(socket().sent, [{
    type: 'presence',
    deviceId: assistant.deviceId,
    deviceName: 'Máy tính',
    visible: true,
    focused: true,
    attentive: true,
    viewingSessionId: null,
    audioReady: false,
  }]);

  focus.mockReturnValue(false);
  fireEvent.blur(window);
  assert.equal(presences().at(-1)?.focused, false);
  focus.mockReturnValue(true);
  fireEvent.focus(window);
  assert.equal(presences().at(-1)?.focused, true);

  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  assert.equal(presences().at(-1)?.visible, false);

  view.rerender(tree('s1'));
  assert.equal(presences().at(-1)?.viewingSessionId, 's1');
  assert.equal(presences().length, 5);
  assert.equal(FakeWebSocket.instances.length, 1);
});

test('a tab nobody touched for a minute says so, until the next touch', () => {
  vi.useFakeTimers();
  render(tree('s1'));
  socket().serverOpens();
  assert.equal(presences().at(-1)?.attentive, true);
  act(() => void vi.advanceTimersByTime(50_000));
  act(() => void fireEvent.pointerMove(document.body));
  act(() => void vi.advanceTimersByTime(59_000));
  assert.equal(presences().length, 1);
  act(() => void vi.advanceTimersByTime(1000));
  assert.deepEqual([presences().length, presences().at(-1)?.attentive], [2, false]);
  for (const touch of [fireEvent.keyDown, fireEvent.wheel]) {
    act(() => void touch(document.body));
    assert.equal(presences().at(-1)?.attentive, true);
    act(() => void vi.advanceTimersByTime(60_000));
    assert.equal(presences().at(-1)?.attentive, false);
  }
});

test('reconnects after a drop and registers again', async () => {
  vi.useFakeTimers();
  render(tree('s1'));
  socket().serverOpens();
  await socket().serverSends({ type: 'state', state: stateWith() });
  socket().serverDrops();
  assert.equal(assistant.connected, false);
  assert.ok(assistant.state);

  act(() => void vi.advanceTimersByTime(3000));
  assert.equal(FakeWebSocket.instances.length, 2);
  socket().serverOpens();
  assert.equal(assistant.connected, true);
  assert.equal(presences().length, 1);
});

// The server refuses the assistant to members (close code 4403), so a member's
// tab never asks, and a refusal is final instead of a retry every 3 seconds.
test("a member's tab never opens the assistant socket", () => {
  vi.useFakeTimers();
  account.isMember = true;
  render(tree(null));
  act(() => void vi.advanceTimersByTime(10_000));
  assert.equal(FakeWebSocket.instances.length, 0);
  assert.equal(assistant.connected, false);
});

test('a socket the server refuses with 4403 is not opened again', () => {
  vi.useFakeTimers();
  render(tree(null));
  socket().serverDrops(4403);
  act(() => void vi.advanceTimersByTime(30_000));
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(assistant.connected, false);
});

test('leaving closes the socket and does not reconnect', () => {
  vi.useFakeTimers();
  const view = render(tree(null));
  socket().serverOpens();
  view.unmount();
  vi.advanceTimersByTime(10_000);
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(socket().readyState, 3);
});

test('speaks a speak frame', async () => {
  render(tree(null));
  socket().serverOpens();
  await socket().serverSends({ type: 'speak', text: 'Xong rồi.', voice: 'truc-ly' });
  assert.deepEqual(speech.speakVietnamese.mock.calls, [['Xong rồi.', 'truc-ly']]);
  assert.equal(assistant.speechProblem, null);
});

test('reports a device without a voice, until it speaks again', async () => {
  render(tree(null));
  socket().serverOpens();
  speech.speakVietnamese.mockImplementation(async () => 'no-voice');
  await socket().serverSends({ type: 'speak', text: 'Một.', voice: null });
  assert.equal(assistant.speechProblem, 'no-voice');
  speech.speakVietnamese.mockImplementation(async () => 'spoken');
  await socket().serverSends({ type: 'speak', text: 'Hai.', voice: null });
  assert.equal(assistant.speechProblem, null);
});

test('a speech problem can be dismissed, and a device forgotten', async () => {
  render(tree(null));
  socket().serverOpens();
  speech.speakVietnamese.mockImplementation(async () => 'no-voice');
  await socket().serverSends({ type: 'speak', text: 'Một.', voice: null });
  act(() => assistant.dismissSpeechProblem());
  assert.equal(assistant.speechProblem, null);
  assistant.forgetDevice('d2');
  assert.deepEqual(socket().sent.at(-1), { type: 'forget-device', deviceId: 'd2' });
});

test('choosing another voice makes read-aloud ask for new audio', async () => {
  render(tree(null));
  socket().serverOpens();
  await socket().serverSends({ type: 'state', state: stateWith({ voice: 'hai-dang' }) });
  const before = voiceConfigSignature();
  await socket().serverSends({ type: 'state', state: stateWith({ voice: 'hai-dang', voiceEnabled: false }) });
  assert.equal(voiceConfigSignature(), before);
  await socket().serverSends({ type: 'state', state: stateWith({ voice: 'truc-ly' }) });
  assert.notEqual(voiceConfigSignature(), before);
});

test('a frame it cannot read is ignored', async () => {
  render(tree(null));
  socket().serverOpens();
  act(() => socket().onmessage?.({ data: '{broken' }));
  await socket().serverSends({ type: 'state', state: stateWith() });
  assert.ok(assistant.state);
});

test('turning sound on remembers it and tells the server', async () => {
  render(tree(null));
  socket().serverOpens();
  await act(async () => assistant.enableAudio());
  assert.equal(assistant.audioReady, true);
  assert.equal(localStorage.getItem('assistantAudioEnabled'), '1');
  assert.equal(presences().at(-1)?.audioReady, true);
});

test('a refused sound shows as blocked and is not remembered', async () => {
  render(tree(null));
  socket().serverOpens();
  speech.unlockVietnameseSpeech.mockImplementation(async () => false);
  await act(async () => assistant.enableAudio());
  assert.equal(assistant.audioReady, false);
  assert.equal(assistant.speechProblem, 'blocked');
  assert.equal(localStorage.getItem('assistantAudioEnabled'), null);
});

test('a device enabled before becomes ready at the first tap of a new page load', async () => {
  localStorage.setItem('assistantAudioEnabled', '1');
  render(tree(null));
  socket().serverOpens();
  assert.equal(assistant.audioReady, false);

  // A phone refuses sound at the press and allows it at the click that follows.
  speech.unlockVietnameseSpeech.mockImplementationOnce(async () => false);
  await act(async () => void fireEvent.pointerDown(document.body));
  assert.equal(assistant.audioReady, false);
  assert.equal(assistant.speechProblem, null);
  await act(async () => void fireEvent.click(document.body));
  assert.equal(assistant.audioReady, true);
  assert.equal(presences().at(-1)?.audioReady, true);

  await act(async () => void fireEvent.click(document.body));
  assert.equal(speech.unlockVietnameseSpeech.mock.calls.length, 2);
});

test('a device never enabled stays quiet when tapped', async () => {
  render(tree(null));
  await act(async () => void fireEvent.click(document.body));
  assert.equal(speech.unlockVietnameseSpeech.mock.calls.length, 0);
});

test('a report the browser blocks makes the tab not ready until the next tap', async () => {
  render(tree(null));
  socket().serverOpens();
  await act(async () => assistant.enableAudio());
  speech.speakVietnamese.mockImplementation(async () => 'blocked');
  await socket().serverSends({ type: 'speak', text: 'Một.', voice: null });
  assert.equal(assistant.speechProblem, 'blocked');
  assert.equal(presences().at(-1)?.audioReady, false);

  await act(async () => void fireEvent.click(document.body));
  assert.equal(assistant.audioReady, true);
  assert.equal(assistant.speechProblem, null);
});

test('the spoken session names step aside while some device reads the reports', async () => {
  const device = { deviceId: 'd1', name: 'Máy tính', selected: true, connected: true, audioReady: true };
  const last = () => setAssistantVoiceActive.mock.lastCall?.[0];
  const view = render(tree(null));
  socket().serverOpens();
  await socket().serverSends({ type: 'state', state: stateWith({ devices: [device] }) });
  assert.equal(last(), true);

  for (const quiet of [{ selected: false }, { connected: false }, { audioReady: false }]) {
    await socket().serverSends({ type: 'state', state: stateWith({ devices: [{ ...device, ...quiet }] }) });
    assert.equal(last(), false);
  }
  await socket().serverSends({ type: 'state', state: stateWith({ devices: [device], voiceEnabled: false }) });
  assert.equal(last(), false);

  await socket().serverSends({ type: 'state', state: stateWith({ devices: [device] }) });
  assert.equal(last(), true);
  socket().serverDrops();
  assert.equal(last(), false);
  view.unmount();
  assert.equal(last(), false);
});

test('turning the voice off stops what is being read', async () => {
  render(tree(null));
  socket().serverOpens();
  await socket().serverSends({ type: 'state', state: stateWith() });
  assert.equal(speech.stopVietnameseSpeech.mock.calls.length, 0);
  await socket().serverSends({ type: 'state', state: stateWith({ voiceEnabled: false }) });
  assert.equal(speech.stopVietnameseSpeech.mock.calls.length, 1);
});

test('the actions send their messages', () => {
  render(tree(null));
  socket().serverOpens();
  socket().sent = [];
  assistant.markSeen();
  assistant.markSeen('s1');
  assistant.resolveApproval('r1', true);
  assistant.setVoiceEnabled(false);
  assistant.setDeviceSelected('d1', true);
  assistant.renameDevice('d1', 'Bàn làm việc');
  assistant.readSummary();
  assistant.setVoice('truc-ly');
  assistant.previewVoice('mai-anh');
  assistant.setReminder({ text: 'họp', dueAt: 5, repeat: null });
  assistant.finishReminder('a');
  assistant.snoozeReminder('a', 10);
  assistant.saveNote({ id: 'n', text: 'wifi', isPinned: true });
  assistant.removeAgendaItem('n');
  assert.deepEqual(socket().sent, [
    { type: 'mark-seen' },
    { type: 'mark-seen', sessionId: 's1' },
    { type: 'resolve-approval', requestId: 'r1', allow: true },
    { type: 'set-voice-enabled', enabled: false },
    { type: 'set-device-selected', deviceId: 'd1', selected: true },
    { type: 'rename-device', deviceId: 'd1', name: 'Bàn làm việc' },
    { type: 'read-summary' },
    { type: 'set-voice', voice: 'truc-ly' },
    { type: 'preview-voice', voice: 'mai-anh' },
    { type: 'set-reminder', text: 'họp', dueAt: 5, repeat: null },
    { type: 'finish-reminder', id: 'a' },
    { type: 'snooze-reminder', id: 'a', minutes: 10 },
    { type: 'save-note', id: 'n', text: 'wifi', isPinned: true },
    { type: 'remove-agenda-item', id: 'n' },
  ]);
});

test('on the assistant\'s page the session being looked at is the conversation', async () => {
  const view = render(tree(null, true));
  socket().serverOpens();
  assert.equal(presences().at(-1)?.viewingSessionId, null);
  const chat = { number: 1, name: 'Trợ lý', isRunning: false, sessionId: 'own', projectId: 'p', projectPath: '/ws', projectName: 'ws' };
  await socket().serverSends({ type: 'state', state: stateWith({ chats: [chat] }) });
  assert.equal(presences().at(-1)?.viewingSessionId, 'own');
  view.rerender(tree('s1'));
  assert.equal(presences().at(-1)?.viewingSessionId, 's1');
});
