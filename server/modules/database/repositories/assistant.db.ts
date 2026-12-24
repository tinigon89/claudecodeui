import { getConnection } from '@/modules/database/connection.js';
import type { AssistantOutcome } from '@/shared/types.js';

/** Used by the Assistant module: finished sessions the user has not looked at, and the devices that can speak. */
export const assistantDb = {
  /** Replaces the session's previous result and makes it unseen again. */
  recordFinished(input: { sessionId: string; outcome: AssistantOutcome; finishedAt: number }): void {
    getConnection()
      .prepare(
        `INSERT INTO assistant_finished_sessions (session_id, outcome, summary, finished_at, seen_at)
         VALUES (?, ?, NULL, ?, NULL)
         ON CONFLICT(session_id) DO UPDATE SET
           outcome = excluded.outcome, summary = NULL, finished_at = excluded.finished_at, seen_at = NULL`
      )
      .run(input.sessionId, input.outcome, input.finishedAt);
  },

  /** `finishedAt` names the finish the summary was made for; a newer one is left alone. */
  setSummary(input: { sessionId: string; finishedAt: number; summary: string; outcome: AssistantOutcome }): void {
    getConnection()
      .prepare(
        `UPDATE assistant_finished_sessions SET summary = ?, outcome = ?
         WHERE session_id = ? AND finished_at = ?`
      )
      .run(input.summary, input.outcome, input.sessionId, input.finishedAt);
  },

  /** Newest first. */
  listUnseen(): Array<{ sessionId: string; outcome: AssistantOutcome; summary: string | null; finishedAt: number }> {
    return getConnection()
      .prepare(
        `SELECT session_id AS sessionId, outcome, summary, finished_at AS finishedAt
         FROM assistant_finished_sessions WHERE seen_at IS NULL
         ORDER BY finished_at DESC, rowid DESC`
      )
      .all() as Array<{ sessionId: string; outcome: AssistantOutcome; summary: string | null; finishedAt: number }>;
  },

  /** `null` marks every session. */
  markSeen(sessionId: string | null, now: number): void {
    getConnection()
      .prepare(
        `UPDATE assistant_finished_sessions SET seen_at = @now
         WHERE seen_at IS NULL AND (@sessionId IS NULL OR session_id = @sessionId)`
      )
      .run({ now, sessionId });
  },

  /** Registers a device once; a known one keeps the name and selection the user gave it. */
  upsertDevice(deviceId: string, name: string): void {
    getConnection()
      .prepare(
        `INSERT INTO assistant_devices (device_id, name, selected, created_at)
         VALUES (?, ?, 0, ?) ON CONFLICT(device_id) DO NOTHING`
      )
      .run(deviceId, name, Date.now());
  },

  listDevices(): Array<{ deviceId: string; name: string; selected: boolean }> {
    const rows = getConnection()
      .prepare('SELECT device_id, name, selected FROM assistant_devices ORDER BY created_at, rowid')
      .all() as Array<{ device_id: string; name: string; selected: number }>;
    return rows.map((row) => ({ deviceId: row.device_id, name: row.name, selected: row.selected === 1 }));
  },

  renameDevice(deviceId: string, name: string): void {
    getConnection().prepare('UPDATE assistant_devices SET name = ? WHERE device_id = ?').run(name, deviceId);
  },

  setDeviceSelected(deviceId: string, selected: boolean): void {
    getConnection()
      .prepare('UPDATE assistant_devices SET selected = ? WHERE device_id = ?')
      .run(selected ? 1 : 0, deviceId);
  },

  deleteDevice(deviceId: string): void {
    getConnection().prepare('DELETE FROM assistant_devices WHERE device_id = ?').run(deviceId);
  },
};
