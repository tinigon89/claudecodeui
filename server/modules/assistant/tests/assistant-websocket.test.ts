import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { WebSocket } from 'ws';

import { handleAssistantConnection } from '@/modules/assistant/websocket/assistant-websocket.service.js';
import type { AssistantCommand } from '@/shared/types.js';

function connect() {
  const calls: string[] = [];
  const received: AssistantCommand[] = [];
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN as number,
    sent: [] as string[],
    closed: false,
    send(data: string) { this.sent.push(data); },
    close() { this.closed = true; },
  });
  handleAssistantConnection(socket as never, {
    register: (_id, send) => { calls.push('register'); send({ type: 'speak', text: 'chào', voice: null }); },
    receive: (_id, command) => { calls.push(command.type); received.push(command); },
    disconnect: () => { calls.push('disconnect'); },
  });
  const say = (message: unknown) => socket.emit('message', Buffer.from(typeof message === 'string' ? message : JSON.stringify(message)));
  return { calls, received, socket, say };
}

const presence = {
  type: 'presence', deviceId: 'd1', deviceName: 'Máy tính', visible: true, focused: true, attentive: true, viewingSessionId: null, audioReady: false,
};

test('the first presence registers the tab, later ones only update it', () => {
  const { calls, received, socket, say } = connect();
  say(presence);
  say({ ...presence, viewingSessionId: 's1' });
  assert.deepEqual(calls, ['register', 'presence', 'presence']);
  assert.deepEqual(socket.sent, ['{"type":"speak","text":"chào","voice":null}']);
  const { type: _type, ...fields } = presence;
  assert.deepEqual(received[0], { type: 'presence', presence: fields });
});

test('commands before presence are ignored', () => {
  const { calls, say } = connect();
  say({ type: 'read-summary' });
  say({ type: 'resolve-approval', requestId: 'r1', allow: true });
  assert.deepEqual(calls, []);
});

test('malformed messages are ignored and keep the connection', () => {
  const { calls, socket, say } = connect();
  say(presence);
  for (const bad of [
    'not json', 'null', '[]', '"text"', { type: 'constructor' }, { type: 'unknown' },
    { ...presence, deviceId: '' }, { ...presence, deviceId: 'x'.repeat(101) }, { ...presence, visible: 'yes' }, { ...presence, attentive: undefined }, { ...presence, viewingSessionId: 5 },
    { type: 'mark-seen', sessionId: 5 }, { type: 'resolve-approval', requestId: 'r1', allow: 'true' }, { type: 'resolve-approval', allow: true },
    { type: 'set-voice-enabled' }, { type: 'set-device-selected', deviceId: 'd1' }, { type: 'rename-device', deviceId: 'd1', name: 5 }, { type: 'forget-device' },
    { type: 'new-chat' }, { type: 'close-chat', sessionId: 5 }, { type: 'start-call' }, { type: 'speak-next-reply' },
    { type: 'finish-reminder' }, { type: 'remove-agenda-item', id: 5 }, { type: 'snooze-reminder', id: 'a' }, { type: 'snooze-reminder', id: 'a', minutes: 1.5 },
    { type: 'set-reminder', text: ' ', dueAt: 5, repeat: null }, { type: 'set-reminder', text: 'x', dueAt: '5', repeat: null },
    { type: 'set-reminder', text: 'x', dueAt: 9e15, repeat: null }, { type: 'set-reminder', text: 'x', dueAt: 5 }, { type: 'set-reminder', id: 5, text: 'x', dueAt: 5, repeat: null },
    { type: 'set-reminder', text: 'x', dueAt: 5, repeat: { every: 'hour' } }, { type: 'set-reminder', text: 'x', dueAt: 5, repeat: { every: 'week', weekdays: [7] } },
    { type: 'save-note', text: 'x' }, { type: 'save-note', text: 'x'.repeat(2001), isPinned: true },
    { type: 'set-voice' }, { type: 'set-voice', voice: 'mai anh\n' }, { type: 'preview-voice', voice: 'Mai Anh' },
  ]) {
    say(bad);
  }
  assert.deepEqual(calls, ['register', 'presence']);
  assert.equal(socket.closed, false);
});

test('every command reaches the service typed', () => {
  const { received, say } = connect();
  say(presence);
  const commands = [
    { type: 'mark-seen' }, { type: 'mark-seen', sessionId: 's1' },
    { type: 'resolve-approval', requestId: 'r1', allow: false },
    { type: 'set-voice-enabled', enabled: false },
    { type: 'set-device-selected', deviceId: 'd1', selected: true },
    { type: 'rename-device', deviceId: 'd1', name: 'PC' },
    { type: 'forget-device', deviceId: 'd1' },
    { type: 'read-summary' },
    { type: 'set-voice', voice: 'mai-anh' }, { type: 'preview-voice', voice: 'truc-ly' },
    { type: 'open-chat' }, { type: 'add-chat' }, { type: 'new-chat', sessionId: 's1' }, { type: 'close-chat', sessionId: 's1' },
    { type: 'speak-next-reply', sessionId: 's1' }, { type: 'start-call', sessionId: 's1' }, { type: 'end-call' },
    { type: 'forget-remembered', id: 'r1' }, { type: 'pause-asking' }, { type: 'resume-asking' },
    { type: 'set-reminder', text: 'họp', dueAt: 5, repeat: null },
    { type: 'set-reminder', id: 'a', text: 'họp', dueAt: 5, repeat: { every: 'week', weekdays: [0, 1] } },
    { type: 'finish-reminder', id: 'a' }, { type: 'snooze-reminder', id: 'a', minutes: 10 }, { type: 'remove-agenda-item', id: 'a' },
    { type: 'save-note', text: 'wifi', isPinned: true }, { type: 'save-note', id: 'n', text: 'wifi', isPinned: false },
  ];
  for (const command of commands) say({ ...command, extra: 'dropped' });
  assert.deepEqual(received.slice(1), commands);
});

test('closing the socket disconnects the tab once', () => {
  const { calls, socket, say } = connect();
  say(presence);
  socket.emit('close');
  socket.emit('error', new Error('gone'));
  assert.deepEqual(calls, ['register', 'presence', 'disconnect']);
});
