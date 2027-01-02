import { randomUUID } from 'node:crypto';

import { WebSocket } from 'ws';

import type { createAssistantService } from '@/modules/assistant/services/assistant.service.js';
import type { AnyRecord, AssistantCommand, AssistantReminderRepeat } from '@/shared/types.js';

const MAX_ID_CHARS = 100;
const MAX_NAME_CHARS = 200;
const MAX_TEXT_CHARS = 2000;

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
const isName = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_NAME_CHARS;
/** Voice ids travel on in a request header. */
const isVoiceId = (value: unknown): value is string => isId(value) && /^[a-z0-9-]+$/.test(value);
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= MAX_TEXT_CHARS;
const isOptionalId = (value: unknown): value is string | undefined => value === undefined || isId(value);
/** Within what a Date can hold. */
const isTime = (value: unknown): value is number => typeof value === 'number' && value > 0 && value < 8.64e15;

/** Undefined for anything that does not say how a reminder repeats; null means that it does not. */
function readRepeat(value: unknown): AssistantReminderRepeat | null | undefined {
  if (value === null) {
    return null;
  }
  const { every, weekdays } = (typeof value === 'object' ? value : {}) as AnyRecord;
  if (every !== 'day' && every !== 'week' && every !== 'month' && every !== 'year') {
    return undefined;
  }
  if (weekdays === undefined) {
    return { every };
  }
  const isValid = Array.isArray(weekdays) && weekdays.length <= 7 && weekdays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  return isValid ? { every, weekdays } : undefined;
}

/** Null for anything that is not a complete, correctly typed command. */
function parseCommand(raw: string): AssistantCommand | null {
  let data: AnyRecord;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }

  switch (data?.type) {
    case 'presence': {
      const { deviceId, deviceName, visible, focused, attentive, viewingSessionId, audioReady } = data;
      const isValid = isId(deviceId) && isName(deviceName) && isFlag(visible) && isFlag(focused) && isFlag(attentive) && isFlag(audioReady)
        && (viewingSessionId === null || isId(viewingSessionId));
      return isValid
        ? { type: 'presence', presence: { deviceId, deviceName, visible, focused, attentive, viewingSessionId, audioReady } }
        : null;
    }
    case 'mark-seen':
      if (data.sessionId === undefined) return { type: 'mark-seen' };
      return isId(data.sessionId) ? { type: 'mark-seen', sessionId: data.sessionId } : null;
    case 'resolve-approval':
      return isId(data.requestId) && isFlag(data.allow)
        ? { type: 'resolve-approval', requestId: data.requestId, allow: data.allow }
        : null;
    case 'set-voice-enabled':
      return isFlag(data.enabled) ? { type: 'set-voice-enabled', enabled: data.enabled } : null;
    case 'set-device-selected':
      return isId(data.deviceId) && isFlag(data.selected)
        ? { type: 'set-device-selected', deviceId: data.deviceId, selected: data.selected }
        : null;
    case 'rename-device':
      return isId(data.deviceId) && isName(data.name)
        ? { type: 'rename-device', deviceId: data.deviceId, name: data.name }
        : null;
    case 'forget-device':
      return isId(data.deviceId) ? { type: 'forget-device', deviceId: data.deviceId } : null;
    case 'new-chat':
    case 'close-chat':
    case 'speak-next-reply':
    case 'start-call':
      return isId(data.sessionId) ? { type: data.type, sessionId: data.sessionId } : null;
    case 'read-summary':
    case 'open-chat':
    case 'add-chat':
    case 'end-call':
    case 'pause-asking':
    case 'resume-asking':
      return { type: data.type };
    case 'forget-remembered':
    case 'finish-reminder':
    case 'remove-agenda-item':
      return isId(data.id) ? { type: data.type, id: data.id } : null;
    case 'snooze-reminder':
      return isId(data.id) && Number.isInteger(data.minutes) ? { type: 'snooze-reminder', id: data.id, minutes: data.minutes } : null;
    case 'set-reminder': {
      const { id, text, dueAt } = data;
      const repeat = readRepeat(data.repeat);
      return isOptionalId(id) && isText(text) && isTime(dueAt) && repeat !== undefined
        ? { type: 'set-reminder', ...(id ? { id } : {}), text, dueAt, repeat }
        : null;
    }
    case 'save-note': {
      const { id, text, isPinned } = data;
      return isOptionalId(id) && isText(text) && isFlag(isPinned)
        ? { type: 'save-note', ...(id ? { id } : {}), text, isPinned }
        : null;
    }
    case 'set-voice':
    case 'preview-voice':
      return isVoiceId(data.voice) ? { type: data.type, voice: data.voice } : null;
    default:
      return null;
  }
}

/**
 * Used by the Assistant module for each authenticated `/assistant-ws` socket.
 * A tab counts only once it has said which device it is, so anything sent
 * before the first presence is dropped.
 */
export function handleAssistantConnection(
  ws: WebSocket,
  service: Pick<ReturnType<typeof createAssistantService>, 'register' | 'receive' | 'disconnect'>,
): void {
  const connectionId = randomUUID();
  let isRegistered = false;

  ws.on('message', (raw) => {
    const command = parseCommand(raw.toString());
    if (!command || (!isRegistered && command.type !== 'presence')) {
      return;
    }
    try {
      if (!isRegistered) {
        isRegistered = true;
        service.register(connectionId, (frame) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
        });
      }
      service.receive(connectionId, command);
    } catch (error) {
      console.error('[Assistant] Could not carry out a command', {
        type: command.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  const leave = () => {
    if (isRegistered) {
      isRegistered = false;
      service.disconnect(connectionId);
    }
  };
  ws.on('close', leave);
  // `ws` closes after an error; the listener only keeps it from being thrown.
  ws.on('error', leave);
}
