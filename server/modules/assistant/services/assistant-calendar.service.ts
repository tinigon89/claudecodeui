import { spawn } from 'node:child_process';
import readline from 'node:readline';

import type { AnyRecord, AssistantEvent } from '@/shared/types.js';

/** How a program that speaks MCP over its standard input and output is started. */
export type CalendarServer = { command: string; args: string[]; env?: Record<string, string> };

const ANSWER_TIMEOUT_MS = 10_000;
const PROTOCOL_VERSION = '2025-06-18';
const MAX_TITLE_CHARS = 300;

/**
 * Used by the Assistant module: one call of a tool, in a process of its own
 * that ends with the answer. Not the MCP library's client, which opens a
 * console window on Windows each time when CloudCLI itself runs without one.
 */
export function callCalendarTool(server: CalendarServer, name: string, input: AnyRecord): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(server.command, server.args, {
      env: { ...process.env, ...server.env },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      child.kill();
      settle();
    };
    const fail = (message: string) => finish(() => reject(new Error(message)));
    const timer = setTimeout(() => fail('The calendar did not answer in time.'), ANSWER_TIMEOUT_MS);
    const send = (message: AnyRecord) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

    child.on('error', (error) => fail(error.message));
    child.on('exit', () => fail('The calendar stopped before it answered.'));
    // Writing to a process that is gone is reported here, and by `exit` too.
    child.stdin.on('error', () => undefined);
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let message: AnyRecord;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message.error) {
        fail(String(message.error.message ?? 'The calendar refused.'));
      } else if (message.id === 1) {
        send({ method: 'notifications/initialized' });
        send({ id: 2, method: 'tools/call', params: { name, arguments: input } });
      } else if (message.id === 2) {
        finish(() => (message.result?.isError
          ? reject(new Error('The calendar could not read its events.'))
          : resolve(message.result?.structuredContent)));
      }
    });

    send({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'cloudcli-assistant', version: '1' } },
    });
  });
}

/** A whole day is given as midnight in UTC; here it is the day that starts at midnight on this machine. */
function toLocalDay(time: number): number {
  const day = new Date(time);
  return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()).getTime();
}

/** Null for anything that is not an appointment with a start. */
function readEvent(value: unknown): AssistantEvent | null {
  const event = (typeof value === 'object' && value !== null ? value : {}) as AnyRecord;
  const startAt = Date.parse(event.start);
  const endAt = Date.parse(event.end);
  if (Number.isNaN(startAt) || event.status === 'CANCELLED') {
    return null;
  }
  const isAllDay = event.all_day === true;
  const toTime = isAllDay ? toLocalDay : (time: number) => time;
  return {
    // A repeated appointment has one id for all its times.
    id: `${event.id}:${startAt}`,
    title: String(event.title ?? '').slice(0, MAX_TITLE_CHARS) || '(không có tên)',
    startAt: toTime(startAt),
    endAt: Number.isNaN(endAt) ? null : toTime(endAt),
    isAllDay,
    location: typeof event.location === 'string' && event.location ? event.location.slice(0, MAX_TITLE_CHARS) : null,
  };
}

/**
 * Used by the Assistant module: the appointments of the next days, read now and
 * then from the calendar tool the user connected to Claude. `list` is null
 * while there is none; a reading that fails leaves the last one in place.
 */
export function createAssistantCalendar(deps: {
  readServer(): CalendarServer | null;
  callTool: typeof callCalendarTool;
  onChange(): void;
  now(): number;
}) {
  let events: AssistantEvent[] | null = null;
  let readAt = 0;
  let reading: Promise<void> | null = null;

  const read = async (): Promise<void> => {
    readAt = deps.now();
    try {
      const server = deps.readServer();
      const answer = server && await deps.callTool(server, 'list_events', {}) as AnyRecord | undefined;
      const next = server
        ? (Array.isArray(answer?.events) ? answer.events : []).flatMap((event: unknown) => readEvent(event) ?? [])
        : null;
      if (JSON.stringify(next) !== JSON.stringify(events)) {
        events = next;
        deps.onChange();
      }
    } catch (error) {
      console.error('[Assistant] Could not read the calendar', { error: error instanceof Error ? error.message : String(error) });
    }
  };

  return {
    list: (): AssistantEvent[] | null => events,

    /** Reads it again unless that was done less than `maxAgeMs` ago. Never fails. */
    async refresh(maxAgeMs: number): Promise<void> {
      if (!reading && deps.now() - readAt >= maxAgeMs) {
        reading = read().finally(() => { reading = null; });
      }
      await reading;
    },
  };
}
