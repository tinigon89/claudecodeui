import { getConnection } from '@/modules/database/connection.js';
import type { AssistantNote, AssistantReminder } from '@/shared/types.js';

type Removable = { removedAt: number | null };
type ReminderRow = Omit<AssistantReminder, 'repeat'> & Removable & { repeat: string | null };
type NoteRow = Omit<AssistantNote, 'isPinned'> & Removable & { isPinned: number };

/** Used by the Assistant module: reminders and notes, those removed lately included. */
export const assistantAgendaDb = {
  listReminders(): Array<AssistantReminder & Removable> {
    const rows = getConnection()
      .prepare(
        `SELECT id, text, due_at AS dueAt, repeat, ringing_for AS ringingFor, snoozed_until AS snoozedUntil,
                removed_at AS removedAt
         FROM assistant_reminders ORDER BY rowid`
      )
      .all() as ReminderRow[];
    return rows.map((row) => ({ ...row, repeat: row.repeat ? JSON.parse(row.repeat) : null }));
  },

  /** Adds it, or replaces the one with the same id. */
  saveReminder(reminder: AssistantReminder & Removable): void {
    getConnection()
      .prepare(
        `INSERT INTO assistant_reminders (id, text, due_at, repeat, ringing_for, snoozed_until, removed_at)
         VALUES (@id, @text, @dueAt, @repeat, @ringingFor, @snoozedUntil, @removedAt)
         ON CONFLICT(id) DO UPDATE SET
           text = excluded.text, due_at = excluded.due_at, repeat = excluded.repeat,
           ringing_for = excluded.ringing_for, snoozed_until = excluded.snoozed_until, removed_at = excluded.removed_at`
      )
      .run({ ...reminder, repeat: reminder.repeat ? JSON.stringify(reminder.repeat) : null });
  },

  listNotes(): Array<AssistantNote & Removable> {
    const rows = getConnection()
      .prepare(
        `SELECT id, text, is_pinned AS isPinned, updated_at AS updatedAt, removed_at AS removedAt
         FROM assistant_notes ORDER BY rowid`
      )
      .all() as NoteRow[];
    return rows.map((row) => ({ ...row, isPinned: row.isPinned === 1 }));
  },

  /** Adds it, or replaces the one with the same id. */
  saveNote(note: AssistantNote & Removable): void {
    getConnection()
      .prepare(
        `INSERT INTO assistant_notes (id, text, is_pinned, updated_at, removed_at)
         VALUES (@id, @text, @isPinned, @updatedAt, @removedAt)
         ON CONFLICT(id) DO UPDATE SET
           text = excluded.text, is_pinned = excluded.is_pinned, updated_at = excluded.updated_at,
           removed_at = excluded.removed_at`
      )
      .run({ ...note, isPinned: note.isPinned ? 1 : 0 });
  },

  /** Forgets for good what was removed before `time`. */
  purgeRemovedBefore(time: number): void {
    for (const table of ['assistant_reminders', 'assistant_notes']) {
      getConnection().prepare(`DELETE FROM ${table} WHERE removed_at < ?`).run(time);
    }
  },
};
