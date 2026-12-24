import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import type { WebSocket } from 'ws';

import { createAssistantDevices } from '@/modules/assistant/services/assistant-devices.service.js';
import { createAssistantMonitor, type MonitorPendingApproval } from '@/modules/assistant/services/assistant-monitor.service.js';
import { createLastReplyReader } from '@/modules/assistant/services/assistant-last-reply.service.js';
import { createOutsideEndingReader } from '@/modules/assistant/services/assistant-outside-ending.service.js';
import { askHaiku, createAssistantSummaryService } from '@/modules/assistant/services/assistant-summary.service.js';
import { createAssistantVoice } from '@/modules/assistant/services/assistant-voice.service.js';
import { createAssistantService } from '@/modules/assistant/services/assistant.service.js';
import { handleAssistantConnection } from '@/modules/assistant/websocket/assistant-websocket.service.js';
import { appConfigDb, assistantDb, sessionsDb } from '@/modules/database/index.js';
import { readClaudeCliSessionStatus, readClaudeTurnEnding, sessionsService } from '@/modules/providers/index.js';
import { chatRunRegistry, onRunSettled, type ProviderRuntimeGateway } from '@/modules/websocket/index.js';
import type { AnyRecord, AssistantSessionRef } from '@/shared/types.js';

const POLL_INTERVAL_MS = 3000;
const VOICES_INTERVAL_MS = 10_000;
const VOICES_TIMEOUT_MS = 3000;
const ANNOUNCE_WINDOW_MS = 10_000;
const SUMMARY_TIMEOUT_MS = 15_000;
/** Enough to reach past the tool calls that can follow the last text. */
const LAST_REPLY_PAGE_SIZE = 50;
const TRANSCRIPT_RETRY_MS = 500;

/** Throwaway work, such as this app's own helper runs, lives in the temp folder. */
function isInTempFolder(directory: string): boolean {
  const relative = path.relative(os.tmpdir(), directory);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isIgnored(sessionId: string): boolean {
  const session = sessionsDb.getSessionById(sessionId);
  return !session || Boolean(session.isArchived) || Boolean(session.project_path && isInTempFolder(session.project_path));
}

function describe(sessionId: string): AssistantSessionRef | null {
  const session = sessionsDb.getSessionById(sessionId);
  if (!session) {
    return null;
  }
  const details = sessionsService.getSessionDetailsById(sessionId);
  return {
    sessionId,
    projectName: details.project?.displayName || path.basename(session.project_path ?? '') || 'Không rõ dự án',
    sessionName: details.summary || 'Phiên chưa đặt tên',
  };
}

function readRunResult(sessionId: string) {
  const run = chatRunRegistry.getRun(sessionId);
  if (!run?.completedAt) {
    return null;
  }
  const complete = run.events.filter((event) => event.kind === 'complete').at(-1);
  return {
    exitCode: typeof complete?.exitCode === 'number' ? complete.exitCode : 0,
    aborted: complete?.aborted === true,
    completedAt: run.completedAt,
  };
}

async function readTerminalStatus(sessionId: string) {
  const providerSessionId = sessionsDb.getSessionById(sessionId)?.provider_session_id;
  return providerSessionId ? readClaudeCliSessionStatus(providerSessionId) : 'gone';
}

/** Whether a terminal session that left the busy list is still in the middle of something. */
async function isStillOpenElsewhere(sessionId: string): Promise<boolean> {
  const status = await readTerminalStatus(sessionId);
  return status === 'busy' || status === 'other';
}

/** Only Claude sessions are seen working outside the app, so the transcript is Claude's. */
async function readTurnEnding(sessionId: string) {
  const transcriptPath = sessionsDb.getSessionById(sessionId)?.jsonl_path;
  if (!transcriptPath) {
    return null;
  }
  try {
    return await readClaudeTurnEnding(transcriptPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

/** Runs without a window. On Windows it ends with CloudCLI even when that is killed; elsewhere it lives on, and the next start uses it. */
function spawnVoiceServer(executable: string) {
  const child = spawn(executable, [], { stdio: 'ignore', windowsHide: true });
  return {
    onExit(listener: () => void) {
      child.once('exit', listener);
      // A missing or blocked executable reports only this.
      child.once('error', (error) => {
        console.warn('[Assistant] The voice server did not start', { executable, error: error.message });
        listener();
      });
    },
    kill: () => { child.kill(); },
  };
}

/**
 * Used by the server entrypoint: connects the assistant's services to the
 * database, the provider runtimes and the chat runs. `start` begins watching;
 * sockets may connect before it.
 */
export function createAssistantModule(deps: { runtime: ProviderRuntimeGateway }): {
  handleConnection(ws: WebSocket): void;
  start(): void;
  stop(): void;
} {
  const listPendingApprovals = (sessionId: string): MonitorPendingApproval[] =>
    (deps.runtime.getPendingApprovalsForSession(sessionId) as AnyRecord[]).map((request) => ({
      requestId: String(request.requestId),
      toolName: String(request.toolName),
      input: request.input,
      receivedAt: new Date(request.receivedAt).getTime(),
    }));

  const monitor = createAssistantMonitor({
    listRunning: () => sessionsService.listRunningSessions(),
    listPendingApprovals,
    readRunResult,
    isStillOpenElsewhere,
    readOutsideEnding: createOutsideEndingReader({
      readTurnEnding,
      isStillOpen: async (sessionId) => await readTerminalStatus(sessionId) !== 'gone',
      retryDelayMs: TRANSCRIPT_RETRY_MS,
    }),
    isIgnored,
    onFinished: (event) => service.handleFinished(event),
    onApprovalRequested: (event) => service.handleApprovalRequested(event),
    onChange: () => service.handleMonitorChange(),
  });

  const readLastReply = createLastReplyReader({
    getRun: (sessionId) => chatRunRegistry.getRun(sessionId),
    readTranscript: async (sessionId) =>
      (await sessionsService.fetchHistory(sessionId, { limit: LAST_REPLY_PAGE_SIZE })).messages,
    now: Date.now,
    retryDelayMs: TRANSCRIPT_RETRY_MS,
  });
  const { summarize } = createAssistantSummaryService({ readLastReply, askModel: askHaiku, timeoutMs: SUMMARY_TIMEOUT_MS });

  const voice = createAssistantVoice({
    executable: process.env.ASSISTANT_VOICE_SERVER || null,
    baseUrl: process.env.VOICE_TTS_API_BASE_URL?.replace(/\/$/, '') || null,
    spawn: spawnVoiceServer,
    fetchJson: async (url) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(VOICES_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`The voice server answered ${response.status}`);
      return response.json();
    },
    config: appConfigDb,
    now: Date.now,
  });

  const service = createAssistantService({
    snapshot: monitor.snapshot,
    listPendingApprovals,
    resolveApproval: (requestId, allow) => deps.runtime.resolveToolApproval(requestId, { allow }),
    summarize,
    describe,
    store: assistantDb,
    devices: createAssistantDevices({ store: assistantDb, config: appConfigDb, now: Date.now }),
    voice,
    now: Date.now,
    announceWindowMs: ANNOUNCE_WINDOW_MS,
  });

  let timer: ReturnType<typeof setInterval> | null = null;
  let voicesTimer: ReturnType<typeof setInterval> | null = null;
  let stopListening: (() => void) | null = null;

  return {
    handleConnection: (ws) => handleAssistantConnection(ws, service),

    start() {
      if (timer) {
        return;
      }
      stopListening = onRunSettled((sessionId) => { void monitor.settle(sessionId); });
      timer = setInterval(() => { void monitor.tick(); }, POLL_INTERVAL_MS);
      timer.unref();
      voice.start();
      voicesTimer = setInterval(() => { void service.refreshVoices(); }, VOICES_INTERVAL_MS);
      voicesTimer.unref();
      void monitor.tick();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      if (voicesTimer) clearInterval(voicesTimer);
      voicesTimer = null;
      voice.stop();
      stopListening?.();
      stopListening = null;
      service.stop();
    },
  };
}
