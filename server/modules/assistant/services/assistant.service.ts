import {
  composeAnnouncement,
  createAssistantAnnouncer,
  type AnnouncementEvent,
} from '@/modules/assistant/services/assistant-announcer.service.js';
import type { createAssistantAgenda } from '@/modules/assistant/services/assistant-agenda.service.js';
import type { createAssistantChat } from '@/modules/assistant/services/assistant-chat.service.js';
import type { createAssistantDevices } from '@/modules/assistant/services/assistant-devices.service.js';
import type { createAssistantGate } from '@/modules/assistant/services/assistant-gate.service.js';
import type { createAssistantMonitor, MonitorPendingApproval } from '@/modules/assistant/services/assistant-monitor.service.js';
import type { createAssistantVoice } from '@/modules/assistant/services/assistant-voice.service.js';
import type { assistantDb } from '@/modules/database/index.js';
import type {
  AnyRecord,
  AssistantApprovalItem,
  AssistantBoard,
  AssistantCommand,
  AssistantEvent,
  AssistantFinishedItem,
  AssistantFrame,
  AssistantOutcome,
  AssistantSessionRef,
  AssistantState,
  AssistantVoice,
} from '@/shared/types.js';

/** These need an answer, not a yes or no, so the board only opens the session. */
const TOOLS_NEEDING_AN_ANSWER = new Set(['AskUserQuestion', 'ExitPlanMode', 'McpElicitation']);
/** Longer content cannot be read on the board, and must not be approved unread. */
const MAX_DETAIL_CHARS = 2000;
const PUSH_DELAY_MS = 100;
const MAX_SUMMARY_ITEMS = 10;
const PREVIEW_TEXT = 'Xin chào, mình là trợ lý của bạn.';

/** Runs the command it is given, so the command alone says what happens. */
const SHELL_TOOL = /^(bash|powershell|shell)$/i;
/** Neither changes what a shell command does. */
const HARMLESS_SHELL_FIELDS = new Set(['command', 'description', 'timeout']);

const prefixLines = (prefix: string, text: string) => text.split('\n').map((line) => `${prefix} ${line}`).join('\n');

/** `shown`, then every field of the input it does not cover. */
function withOtherFields(shown: string, fields: AnyRecord, covered: Set<string>): string {
  const others = Object.entries(fields).filter(([name]) => !covered.has(name));
  return others.length === 0 ? shown : `${shown}\n${JSON.stringify(Object.fromEntries(others), null, 2)}`;
}

/** The content being approved, with nothing left out: a command, a file change, or the raw input. */
function describeInput(toolName: string, input: unknown): string {
  const fields = (input ?? {}) as AnyRecord;
  if (toolName === 'AskUserQuestion' && Array.isArray(fields.questions)) {
    return fields.questions.map((entry: AnyRecord) => String(entry?.question ?? '')).join('\n');
  }
  if (toolName === 'ExitPlanMode' && typeof fields.plan === 'string') {
    return fields.plan;
  }
  if (toolName === 'McpElicitation' && typeof fields.message === 'string') {
    return fields.message;
  }
  if (SHELL_TOOL.test(toolName) && typeof fields.command === 'string') {
    return withOtherFields(fields.command, fields, HARMLESS_SHELL_FIELDS);
  }
  if (toolName === 'Write' && typeof fields.file_path === 'string' && typeof fields.content === 'string') {
    return withOtherFields(`${fields.file_path}\n${fields.content}`, fields, new Set(['file_path', 'content']));
  }
  if (toolName === 'Edit' && typeof fields.file_path === 'string'
    && typeof fields.old_string === 'string' && typeof fields.new_string === 'string') {
    const scope = fields.replace_all === true ? ' (mọi chỗ khớp)' : '';
    return withOtherFields(
      `${fields.file_path}${scope}\n${prefixLines('-', fields.old_string)}\n${prefixLines('+', fields.new_string)}`,
      fields,
      new Set(['file_path', 'old_string', 'new_string', 'replace_all']),
    );
  }
  return JSON.stringify(input, null, 2) ?? '';
}

/**
 * Used by the Assistant module: holds the board together. It records what the
 * monitor notices, has it summarized and announced, and carries out what
 * clients ask for. Clients always get the whole state, so a missed push heals
 * with the next one.
 */
export function createAssistantService(deps: {
  snapshot: ReturnType<typeof createAssistantMonitor>['snapshot'];
  /** Asked live: the snapshot can be a poll behind an answer given in the chat. */
  listPendingApprovals(sessionId: string): MonitorPendingApproval[];
  resolveApproval(requestId: string, allow: boolean): void;
  summarize(sessionId: string): Promise<{ summary: string; needsAttention: boolean } | null>;
  /** Null when the session no longer exists. */
  describe(sessionId: string): AssistantSessionRef | null;
  store: Pick<typeof assistantDb, 'recordFinished' | 'setSummary' | 'listUnseen' | 'markSeen'>;
  devices: ReturnType<typeof createAssistantDevices>;
  voice: Pick<ReturnType<typeof createAssistantVoice>, 'listVoices' | 'current' | 'select'>;
  chat: Pick<ReturnType<typeof createAssistantChat>,
    'list' | 'open' | 'add' | 'startNew' | 'close' | 'isConversation' | 'reportsOn' | 'listenForReply' | 'startCall' | 'endCall' | 'disconnect'>;
  gate: Pick<ReturnType<typeof createAssistantGate>, 'listRemembered' | 'forget' | 'pause' | 'resume' | 'readPausedUntil'>;
  agenda: Pick<ReturnType<typeof createAssistantAgenda>, 'list' | 'setReminder' | 'finishReminder' | 'snoozeReminder' | 'saveNote' | 'remove'>;
  /** Null while no calendar is connected. */
  listEvents(): AssistantEvent[] | null;
  now(): number;
  announceWindowMs: number;
}) {
  const clients = new Map<string, { send(frame: AssistantFrame): void; greeted: boolean }>();
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPushed = '';
  let voices: AssistantVoice[] = [];

  /** Oldest first: a new request goes below the one being read, never in its place. */
  const listWaiting = (): AssistantApprovalItem[] => deps.snapshot().waiting.flatMap((request) => {
    const session = deps.describe(request.sessionId);
    const isPending = deps.listPendingApprovals(request.sessionId).some((entry) => entry.requestId === request.requestId);
    if (!session || !isPending) {
      return [];
    }
    const detail = describeInput(request.toolName, request.input);
    const fits = detail.length <= MAX_DETAIL_CHARS;
    return [{
      ...session,
      requestId: request.requestId,
      toolName: request.toolName,
      detail: fits ? detail : `${detail.slice(0, MAX_DETAIL_CHARS)}…`,
      answerable: fits && !TOOLS_NEEDING_AN_ANSWER.has(request.toolName),
      receivedAt: request.receivedAt,
    }];
  }).sort((a, b) => a.receivedAt - b.receivedAt);

  const readBoard = (): AssistantBoard => {
    const waiting = listWaiting();
    const active = deps.snapshot().running;
    const waitingIds = new Set(waiting.map((item) => item.sessionId));
    const activeIds = new Set(active.map((item) => item.sessionId));
    const ended = deps.store.listUnseen().flatMap((row): AssistantFinishedItem[] => {
      // Working again: its next finish replaces this one.
      const session = activeIds.has(row.sessionId) ? null : deps.describe(row.sessionId);
      return session ? [{ ...session, outcome: row.outcome, summary: row.summary, finishedAt: row.finishedAt }] : [];
    });

    return {
      waiting,
      running: active.flatMap((entry) => {
        // Its own work shows in the conversation, which is on the same page.
        const session = waitingIds.has(entry.sessionId) || deps.chat.isConversation(entry.sessionId) ? null : deps.describe(entry.sessionId);
        return session ? [{ ...session, startedAt: entry.startedAt, background: entry.background }] : [];
      }),
      finished: ended.filter((item) => item.outcome === 'completed'),
      failed: ended.filter((item) => item.outcome === 'failed'),
    };
  };

  const readState = (): AssistantState => ({
    board: readBoard(),
    devices: deps.devices.list(),
    voiceEnabled: deps.devices.isVoiceEnabled(),
    voices,
    voice: deps.voice.current(),
    chats: deps.chat.list(),
    remembered: deps.gate.listRemembered(),
    askPausedUntil: deps.gate.readPausedUntil(),
    agenda: { ...deps.agenda.list(), events: deps.listEvents() },
  });

  const sendState = () => {
    const state = readState();
    const serialized = JSON.stringify(state);
    if (serialized === lastPushed) {
      return;
    }
    lastPushed = serialized;
    for (const client of clients.values()) {
      if (client.greeted) client.send({ type: 'state', state });
    }
  };

  /** For work nobody awaits: thrown there, an error would end the server and every running session. */
  const logFailure = (what: string) => (error: unknown) => {
    console.error(`[Assistant] ${what}`, { error: error instanceof Error ? error.message : String(error) });
  };

  /** Pushes soon rather than now, so a burst of changes is one frame. */
  const pushState = () => {
    if (pushTimer) {
      return;
    }
    pushTimer = setTimeout(() => {
      pushTimer = null;
      try {
        sendState();
      } catch (error) {
        logFailure('Could not send the board')(error);
      }
    }, PUSH_DELAY_MS);
    pushTimer.unref?.();
  };

  const isStillNews = (event: AnnouncementEvent): boolean => {
    if (deps.devices.isBeingViewed(event.sessionId)) {
      return false;
    }
    if (event.kind === 'approval') {
      return deps.listPendingApprovals(event.sessionId).some((request) => request.requestId === event.requestId);
    }
    return !deps.snapshot().running.some((entry) => entry.sessionId === event.sessionId)
      && deps.store.listUnseen().some((row) => row.sessionId === event.sessionId);
  };

  const speak = (text: string, connectionId?: string): void => {
    for (const id of connectionId ? [connectionId] : deps.devices.pickSpeakers()) {
      clients.get(id)?.send({ type: 'speak', text, voice: deps.voice.current(), ...(connectionId ? { isReply: true } : {}) });
    }
  };

  const announcer = createAssistantAnnouncer({
    windowMs: deps.announceWindowMs,
    isStillNews,
    speak: (text) => speak(text),
  });

  /** Asked now and then, because the voice server starts and stops on its own time. */
  const refreshVoices = async (): Promise<void> => {
    if (clients.size > 0) {
      try {
        voices = await deps.voice.listVoices();
      } catch (error) {
        logFailure('Could not list the voices')(error);
      }
      pushState();
    }
  };

  const summarizeAndAnnounce = async (session: AssistantSessionRef, outcome: AssistantOutcome, finishedAt: number) => {
    const result = await deps.summarize(session.sessionId);
    const finalOutcome: AssistantOutcome = result?.needsAttention ? 'failed' : outcome;
    if (result) {
      deps.store.setSummary({ sessionId: session.sessionId, finishedAt, summary: result.summary, outcome: finalOutcome });
      pushState();
    }
    if (deps.chat.reportsOn(session.sessionId)) {
      return;
    }
    announcer.push({ kind: 'finished', ...session, outcome: finalOutcome, summary: result?.summary ?? null });
  };

  const readSummaryText = (): string => {
    const board = readBoard();
    const events: AnnouncementEvent[] = [
      ...board.waiting.map((item): AnnouncementEvent => ({ kind: 'approval', ...item })),
      ...[...board.failed, ...board.finished].map((item): AnnouncementEvent => ({ kind: 'finished', ...item })),
    ];
    return composeAnnouncement(events, MAX_SUMMARY_ITEMS) || 'Không có gì mới.';
  };

  return {
    handleFinished({ sessionId, outcome }: { sessionId: string; outcome: AssistantOutcome }): void {
      const session = deps.describe(sessionId);
      if (!session) {
        return;
      }
      if (deps.chat.isConversation(sessionId)) {
        pushState();
        return;
      }
      const finishedAt = deps.now();
      deps.store.recordFinished({ sessionId, outcome, finishedAt });
      if (deps.devices.isBeingViewed(sessionId)) {
        deps.store.markSeen(sessionId, finishedAt);
        pushState();
        return;
      }
      pushState();
      void summarizeAndAnnounce(session, outcome, finishedAt).catch((error: unknown) => {
        console.error('[Assistant] Could not report a finished session', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    },

    handleApprovalRequested(request: { sessionId: string } & MonitorPendingApproval): void {
      const session = deps.describe(request.sessionId);
      if (session) {
        const answerable = !TOOLS_NEEDING_AN_ANSWER.has(request.toolName);
        announcer.push({ kind: 'approval', ...session, requestId: request.requestId, answerable });
      }
    },

    handleMonitorChange: pushState,
    readBoard,
    /** Reads `text` out in one tab, or without one on the devices chosen for reports. */
    speak,
    refreshVoices,

    /** Adds a tab. It gets its first state with its first presence, sent right after this. */
    register(connectionId: string, send: (frame: AssistantFrame) => void): void {
      clients.set(connectionId, { send, greeted: false });
    },

    receive(connectionId: string, command: AssistantCommand): void {
      const client = clients.get(connectionId);
      if (!client) {
        return;
      }

      switch (command.type) {
        case 'presence': {
          deps.devices.updatePresence(connectionId, command.presence);
          const { viewingSessionId } = command.presence;
          if (viewingSessionId && deps.devices.isBeingViewed(viewingSessionId)) {
            deps.store.markSeen(viewingSessionId, deps.now());
          }
          if (!client.greeted) {
            client.greeted = true;
            client.send({ type: 'state', state: readState() });
            void refreshVoices();
          }
          break;
        }
        case 'mark-seen':
          deps.store.markSeen(command.sessionId ?? null, deps.now());
          break;
        case 'resolve-approval':
          if (listWaiting().some((item) => item.requestId === command.requestId && item.answerable)) {
            deps.resolveApproval(command.requestId, command.allow);
          }
          break;
        case 'set-voice-enabled':
          deps.devices.setVoiceEnabled(command.enabled);
          break;
        case 'set-device-selected':
          deps.devices.setSelected(command.deviceId, command.selected);
          break;
        case 'rename-device':
          deps.devices.rename(command.deviceId, command.name);
          break;
        case 'forget-device':
          deps.devices.forget(command.deviceId);
          break;
        case 'read-summary':
          client.send({ type: 'speak', text: readSummaryText(), voice: deps.voice.current() });
          return;
        case 'set-voice':
          void deps.voice.select(command.voice).then(pushState).catch(logFailure('Could not choose the voice'));
          return;
        case 'preview-voice':
          client.send({ type: 'speak', text: PREVIEW_TEXT, voice: command.voice });
          return;
        case 'open-chat':
          deps.chat.open();
          break;
        case 'new-chat':
          deps.chat.startNew(command.sessionId);
          break;
        case 'add-chat':
          deps.chat.add();
          break;
        case 'close-chat':
          deps.chat.close(command.sessionId);
          break;
        case 'speak-next-reply':
          deps.chat.listenForReply(connectionId, command.sessionId);
          return;
        case 'start-call':
          deps.chat.startCall(connectionId, command.sessionId);
          return;
        case 'end-call':
          deps.chat.endCall(connectionId);
          return;
        case 'forget-remembered':
          deps.gate.forget(command.id);
          break;
        case 'pause-asking':
          deps.gate.pause();
          break;
        case 'resume-asking':
          deps.gate.resume();
          break;
        // The page checks what it sends; what is refused here all the same was changed on another device.
        case 'set-reminder':
          deps.agenda.setReminder(command);
          break;
        case 'finish-reminder':
          deps.agenda.finishReminder(command.id);
          break;
        case 'snooze-reminder':
          deps.agenda.snoozeReminder(command.id, command.minutes);
          break;
        case 'save-note':
          deps.agenda.saveNote(command);
          break;
        case 'remove-agenda-item':
          deps.agenda.remove(command.id);
          break;
      }
      pushState();
    },

    disconnect(connectionId: string): void {
      clients.delete(connectionId);
      deps.chat.disconnect(connectionId);
      deps.devices.disconnect(connectionId);
      pushState();
    },

    stop(): void {
      announcer.stop();
      if (pushTimer) clearTimeout(pushTimer);
      pushTimer = null;
    },
  };
}
