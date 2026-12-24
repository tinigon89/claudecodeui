import os from 'node:os';
import path from 'node:path';

import type { WebSocket } from 'ws';

import { createAssistantDevices } from '@/modules/assistant/services/assistant-devices.service.js';
import { createAssistantMonitor, type MonitorPendingApproval } from '@/modules/assistant/services/assistant-monitor.service.js';
import { askHaiku, createAssistantSummaryService } from '@/modules/assistant/services/assistant-summary.service.js';
import { createAssistantService } from '@/modules/assistant/services/assistant.service.js';
import { handleAssistantConnection } from '@/modules/assistant/websocket/assistant-websocket.service.js';
import { appConfigDb, assistantDb, sessionsDb } from '@/modules/database/index.js';
import { readClaudeCliSessionStatus, sessionsService } from '@/modules/providers/index.js';
import { chatRunRegistry, onRunSettled, type ProviderRuntimeGateway } from '@/modules/websocket/index.js';
import type { AnyRecord, AssistantSessionRef } from '@/shared/types.js';

const POLL_INTERVAL_MS = 3000;
const ANNOUNCE_WINDOW_MS = 10_000;
const SUMMARY_TIMEOUT_MS = 15_000;
/** Enough to reach past the tool calls that can follow the last text. */
const LAST_REPLY_PAGE_SIZE = 50;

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

async function readLastReply(sessionId: string): Promise<string | null> {
  const { messages } = await sessionsService.fetchHistory(sessionId, { limit: LAST_REPLY_PAGE_SIZE });
  const reply = messages.filter((message) => message.kind === 'text' && message.role === 'assistant' && message.content).at(-1);
  return reply?.content ?? null;
}

/** Whether a terminal session that left the busy list is still in the middle of something. */
async function isStillOpenElsewhere(sessionId: string): Promise<boolean> {
  const providerSessionId = sessionsDb.getSessionById(sessionId)?.provider_session_id;
  if (!providerSessionId) {
    return false;
  }
  const status = await readClaudeCliSessionStatus(providerSessionId);
  return status === 'busy' || status === 'other';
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
    isIgnored,
    onFinished: (event) => service.handleFinished(event),
    onApprovalRequested: (event) => service.handleApprovalRequested(event),
    onChange: () => service.handleMonitorChange(),
  });

  const { summarize } = createAssistantSummaryService({ readLastReply, askModel: askHaiku, timeoutMs: SUMMARY_TIMEOUT_MS });

  const service = createAssistantService({
    snapshot: monitor.snapshot,
    listPendingApprovals,
    resolveApproval: (requestId, allow) => deps.runtime.resolveToolApproval(requestId, { allow }),
    summarize,
    describe,
    store: assistantDb,
    devices: createAssistantDevices({ store: assistantDb, config: appConfigDb, now: Date.now }),
    now: Date.now,
    announceWindowMs: ANNOUNCE_WINDOW_MS,
  });

  let timer: ReturnType<typeof setInterval> | null = null;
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
      void monitor.tick();
    },

    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      stopListening?.();
      stopListening = null;
      service.stop();
    },
  };
}
