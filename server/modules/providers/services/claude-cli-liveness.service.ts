import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { SessionOpenElsewhere } from '@/shared/types.js';

/**
 * One Claude CLI process that is currently producing a response.
 *
 * `providerSessionId` is Claude's own session id, which is what the registry
 * records; callers map it onto an app session themselves. `startedAt` is when
 * the session last changed what it does: its terminal may be open for days.
 */
type LiveClaudeCliSession = {
  providerSessionId: string;
  startedAt: number;
};

/** What the registry says about a process that is still alive. */
type ClaudeCliRecord = LiveClaudeCliSession & { status: unknown; entrypoint: unknown };

/**
 * Claude Code keeps one file per running session here, named `<pid>.json`.
 * The directory belongs to the CLI, not to CloudCLI: it is only ever read.
 */
const registryDirectory = () => path.join(os.homedir(), '.claude', 'sessions');

/** What the processes of CloudCLI's own chats call themselves (`CLAUDE_CODE_ENTRYPOINT`). */
const OWN_ENTRYPOINT = 'claudecodeui';
/** Claude Code's extension, in VS Code and in every editor built on it. */
const EDITOR_ENTRYPOINT = 'claude-vscode';

/**
 * Upper bound on registry files inspected per poll.
 *
 * The running-sessions endpoint is polled continuously, so a directory left
 * full of stale files by repeated crashes must not turn every poll into
 * unbounded filesystem work. Real installations hold a handful of entries.
 */
const MAX_REGISTRY_FILES = 256;

/**
 * Whether `pid` is still the process the registry recorded.
 *
 * A registry file outlives a crash, so its mere presence proves nothing. The
 * signal-0 probe answers "does this pid exist" (EPERM means it exists but is
 * owned by someone else, which still counts), and on Linux the recorded
 * `procStart` is compared against the kernel's start-time for that pid so a
 * reused pid cannot be mistaken for the original process.
 */
async function isRecordedProcessAlive(pid: number, procStart: unknown): Promise<boolean> {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'EPERM') {
      return false;
    }
  }

  if (process.platform !== 'linux' || typeof procStart !== 'string' || !procStart) {
    return true;
  }

  try {
    const stat = await fsp.readFile(`/proc/${pid}/stat`, 'utf8');
    // The comm field is parenthesised and may itself contain spaces, so the
    // fields are counted from the last ')'. starttime is the 22nd field
    // overall, i.e. the 20th of what follows the comm field.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return fields[19] === procStart;
  } catch {
    // No procfs entry means the process is gone between the two checks.
    return false;
  }
}

/** Reads one registry file, returning null for anything that is not a live session. */
async function readLiveRecord(filePath: string): Promise<ClaudeCliRecord | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fsp.readFile(filePath, 'utf8'));
  } catch {
    // Unreadable, half-written or malformed entries are simply not evidence
    // of a running session.
    return null;
  }

  const record = parsed as Record<string, unknown> | null;
  if (!record || typeof record !== 'object') {
    return null;
  }

  const providerSessionId = typeof record.sessionId === 'string' ? record.sessionId : '';
  const pid = typeof record.pid === 'number' ? record.pid : NaN;
  if (!providerSessionId || !Number.isInteger(pid) || pid <= 0) {
    return null;
  }

  if (!(await isRecordedProcessAlive(pid, record.procStart))) {
    return null;
  }

  // Older CLIs do not record the change, only when the process started.
  const startedAt = [record.statusUpdatedAt, record.startedAt].find((time) => typeof time === 'number') ?? Date.now();
  return { providerSessionId, startedAt, status: record.status, entrypoint: record.entrypoint };
}

/** Every live CLI session in the registry, whatever it is doing. Throws when the registry cannot be read. */
async function listLiveRecords(): Promise<ClaudeCliRecord[]> {
  let entries: string[];
  try {
    entries = await fsp.readdir(registryDirectory());
  } catch (error) {
    // No registry directory at all is the normal case for an install that has
    // never run the CLI.
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const registryFiles = entries.filter((entry) => entry.endsWith('.json')).slice(0, MAX_REGISTRY_FILES);
  const records = await Promise.all(
    registryFiles.map((entry) => readLiveRecord(path.join(registryDirectory(), entry))),
  );
  return records.filter((record): record is ClaudeCliRecord => record !== null);
}

/**
 * Lists the Claude CLI sessions that are mid-turn right now.
 *
 * Used by the providers module's sessions service so the running-sessions poll
 * also reports turns driven outside CloudCLI's own chat runs — including the
 * `claude` processes CloudCLI itself spawns for the Shell view, which live in
 * the PTY map rather than the chat-run registry. Liveness is ephemeral, so it
 * is recomputed on every read instead of being cached or persisted.
 */
export async function listBusyClaudeCliSessions(): Promise<LiveClaudeCliSession[]> {
  // An unreadable registry is not worth failing the poll for.
  const records = await listLiveRecords().catch((): ClaudeCliRecord[] => []);
  return records
    .filter((record) => record.status === 'busy')
    .map(({ providerSessionId, startedAt }) => ({ providerSessionId, startedAt }));
}

/**
 * What one Claude CLI session is doing, by Claude's own session id. Used by the
 * Assistant module to tell a session that finished from one that only left the
 * `busy` list, for example to ask for approval: that is `other`. `gone` means
 * no live process holds the session; an unreadable registry is an error, because
 * it says nothing about the session.
 */
export async function readClaudeCliSessionStatus(
  providerSessionId: string,
): Promise<'busy' | 'idle' | 'other' | 'gone'> {
  const statuses = (await listLiveRecords())
    .filter((record) => record.providerSessionId === providerSessionId)
    .map((record) => record.status);

  // The same session can be open in two terminals; the busiest one decides.
  if (statuses.includes('busy')) return 'busy';
  if (statuses.some((status) => status !== 'idle')) return 'other';
  return statuses.length > 0 ? 'idle' : 'gone';
}

/** The name of the editor Claude's extension runs in, when there is only one: the registry does not say which. */
async function readEditorName(): Promise<string | null> {
  const directory = path.join(os.homedir(), '.claude', 'ide');
  const files = await fsp.readdir(directory).catch((): string[] => []);
  const names = await Promise.all(files.filter((file) => file.endsWith('.lock')).slice(0, MAX_REGISTRY_FILES).map(async (file) => {
    try {
      return (JSON.parse(await fsp.readFile(path.join(directory, file), 'utf8')) as { ideName?: unknown }).ideName;
    } catch {
      return null;
    }
  }));
  const known = new Set(names.filter((name): name is string => typeof name === 'string' && name !== ''));
  return known.size === 1 ? [...known][0] : null;
}

/**
 * Whether a program other than CloudCLI's own chats has a Claude session open,
 * by Claude's own session id. Used by the sessions service: each program keeps
 * the conversation in memory and sees nothing the other adds to it. Null when
 * nobody else has it open, or when the registry cannot be read.
 */
export async function readSessionOpenElsewhere(providerSessionId: string): Promise<SessionOpenElsewhere | null> {
  const records = (await listLiveRecords().catch((): ClaudeCliRecord[] => []))
    // Older CLIs do not say what started them; that alone is no reason to warn.
    .filter((record) => record.providerSessionId === providerSessionId
      && typeof record.entrypoint === 'string' && record.entrypoint !== OWN_ENTRYPOINT);
  const record = records.find(({ status }) => status !== 'idle') ?? records[0];
  if (!record) {
    return null;
  }
  const isEditor = record.entrypoint === EDITOR_ENTRYPOINT;
  return {
    program: isEditor ? 'editor' : record.entrypoint === 'cli' ? 'terminal' : 'other',
    name: isEditor ? await readEditorName() : null,
    isWorking: record.status !== 'idle',
  };
}
