import { randomUUID } from 'node:crypto';

import type { assistantAgendaDb } from '@/modules/database/index.js';
import type { AssistantAgenda, AssistantNote, AssistantReminder, AssistantReminderRepeat } from '@/shared/types.js';

/** How long something removed can still be brought back. */
const REMOVED_KEPT_MS = 30 * 24 * 60 * 60_000;
/** A time picked as "now" has passed by the time it gets here. */
const PAST_TOLERANCE_MS = 60_000;
const MINUTE_MS = 60_000;
const MAX_TEXT_CHARS = 2000;
const MAX_SNOOZE_MINUTES = 7 * 24 * 60;

type Result<Value> = { value: Value } | { error: string };

const NOT_FOUND = { error: 'Không có mục này.' };

/** That day of the month, or its last day when it is shorter. */
function atMonthDay(time: Date, year: number, month: number, monthDay: number): Date {
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(monthDay, lastDay), time.getHours(), time.getMinutes(), time.getSeconds());
}

/**
 * Used by the agenda and its tests: the first time after `after` at which a
 * reminder comes back, counted from one of its times. By the calendar and not
 * by adding hours, so that eight o'clock stays eight o'clock when clocks change.
 */
export function findNextTime(from: number, repeat: AssistantReminderRepeat, after: number): number {
  const weekdays = repeat.every === 'week' && repeat.weekdays?.length ? repeat.weekdays : null;
  let time = new Date(from);
  const step = () => {
    if (repeat.every === 'month' || repeat.every === 'year') {
      const months = repeat.every === 'month' ? 1 : 12;
      time = atMonthDay(time, time.getFullYear(), time.getMonth() + months, repeat.monthDay ?? time.getDate());
    } else {
      time = new Date(time);
      time.setDate(time.getDate() + (repeat.every === 'week' && !weekdays ? 7 : 1));
    }
  };
  while (time.getTime() <= after || (weekdays && !weekdays.includes(time.getDay()))) {
    step();
  }
  return time.getTime();
}

/** Used by the Assistant module: the user's reminders and notes, and the ringing of what is due. */
export function createAssistantAgenda(deps: {
  store: typeof assistantAgendaDb;
  /** Told once for all that became due at the same look at the clock. */
  onRing(reminders: AssistantReminder[]): void;
  onChange(): void;
  now(): number;
}) {
  type StoredReminder = ReturnType<typeof deps.store.listReminders>[number];

  const findReminder = (id: string) => deps.store.listReminders().find((entry) => entry.id === id && entry.removedAt === null);
  const findNote = (id: string) => deps.store.listNotes().find((entry) => entry.id === id && entry.removedAt === null);
  const toMinute = (time: number) => Math.floor(time / MINUTE_MS) * MINUTE_MS;
  const readText = (text: string) => text.trim().slice(0, MAX_TEXT_CHARS);

  const saveReminder = (reminder: StoredReminder): AssistantReminder => {
    deps.store.saveReminder(reminder);
    deps.onChange();
    const { removedAt: _removedAt, ...shown } = reminder;
    return shown;
  };

  const list = (): Omit<AssistantAgenda, 'events'> => {
    const isThere = ({ removedAt }: { removedAt: number | null }) => removedAt === null;
    const nextTime = (reminder: AssistantReminder) =>
      Math.min(reminder.snoozedUntil ?? Infinity, reminder.ringingFor ?? Infinity, reminder.dueAt ?? Infinity);
    return {
      reminders: deps.store.listReminders().filter(isThere)
        .map(({ removedAt: _removedAt, ...reminder }) => reminder)
        .sort((left, right) => nextTime(left) - nextTime(right)),
      notes: deps.store.listNotes().filter(isThere)
        .map(({ removedAt: _removedAt, ...note }) => note)
        .sort((left, right) => Number(right.isPinned) - Number(left.isPinned) || right.updatedAt - left.updatedAt),
    };
  };

  return {
    list,

    /** What was removed lately, for bringing it back. */
    listRemoved(): Array<{ id: string; text: string; removedAt: number }> {
      return [...deps.store.listReminders(), ...deps.store.listNotes()]
        .flatMap(({ id, text, removedAt }) => (removedAt === null ? [] : [{ id, text, removedAt }]))
        .sort((left, right) => right.removedAt - left.removedAt);
    },

    /** Adds a reminder, or changes the one with `id`: what is left out stays as it is. */
    setReminder(input: {
      id?: string;
      text?: string;
      dueAt?: number;
      repeat?: AssistantReminderRepeat | null;
    }): Result<AssistantReminder> {
      const known = input.id === undefined ? undefined : findReminder(input.id);
      if (input.id !== undefined && !known) {
        return NOT_FOUND;
      }
      const text = input.text === undefined ? known?.text ?? '' : readText(input.text);
      if (!text) {
        return { error: 'Cần nội dung nhắc.' };
      }
      const givenTime = input.dueAt ?? known?.dueAt ?? known?.ringingFor ?? known?.snoozedUntil;
      if (givenTime === undefined || givenTime === null || !Number.isFinite(givenTime)) {
        return { error: 'Cần ngày giờ nhắc.' };
      }
      const wantedTime = toMinute(givenTime);
      const wantedRepeat = input.repeat === undefined ? known?.repeat ?? null : input.repeat;
      const isTimeUntouched = known !== undefined && input.dueAt === undefined && input.repeat === undefined;
      if (isTimeUntouched) {
        return { value: saveReminder({ ...known, text }) };
      }

      // In February a reminder for the 31st shows the 28th; saving that again must not make it one for the 28th.
      const isSameDay = known?.repeat?.every === wantedRepeat?.every && known?.dueAt != null
        && new Date(known.dueAt).toDateString() === new Date(wantedTime).toDateString();
      const monthDay = (isSameDay ? known.repeat?.monthDay : undefined) ?? new Date(wantedTime).getDate();
      const repeat = wantedRepeat && {
        every: wantedRepeat.every,
        ...(wantedRepeat.every === 'week' && wantedRepeat.weekdays?.length ? { weekdays: [...new Set(wantedRepeat.weekdays)].sort() } : {}),
        ...(wantedRepeat.every === 'month' || wantedRepeat.every === 'year' ? { monthDay } : {}),
      };
      const earliest = toMinute(deps.now()) - PAST_TOLERANCE_MS;
      if (!repeat && wantedTime < earliest) {
        return { error: 'Giờ đó đã qua rồi.' };
      }
      return {
        value: saveReminder({
          id: known?.id ?? randomUUID(),
          text,
          dueAt: repeat ? findNextTime(wantedTime, repeat, Math.max(earliest, wantedTime - 1)) : wantedTime,
          repeat,
          ringingFor: null,
          snoozedUntil: null,
          removedAt: null,
        }),
      };
    },

    /** Answered: one that repeats waits for its next time, any other is done with. */
    finishReminder(id: string): Result<AssistantReminder> {
      const reminder = findReminder(id);
      if (!reminder) {
        return NOT_FOUND;
      }
      const isOver = reminder.repeat === null;
      return { value: saveReminder({ ...reminder, ringingFor: null, snoozedUntil: null, removedAt: isOver ? deps.now() : null }) };
    },

    snoozeReminder(id: string, minutes: number): Result<AssistantReminder> {
      const reminder = findReminder(id);
      if (!reminder || reminder.ringingFor === null) {
        return { error: 'Lời nhắc này không đang reo.' };
      }
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_SNOOZE_MINUTES) {
        return { error: 'Số phút không hợp lệ.' };
      }
      return { value: saveReminder({ ...reminder, ringingFor: null, snoozedUntil: deps.now() + minutes * 60_000 }) };
    },

    /** Adds a note, or changes the one with `id`: what is left out stays as it is. */
    saveNote(input: { id?: string; text?: string; isPinned?: boolean }): Result<AssistantNote> {
      const known = input.id === undefined ? undefined : findNote(input.id);
      if (input.id !== undefined && !known) {
        return NOT_FOUND;
      }
      const text = input.text === undefined ? known?.text ?? '' : readText(input.text);
      if (!text) {
        return { error: 'Cần nội dung ghi chú.' };
      }
      const note = {
        id: known?.id ?? randomUUID(),
        text,
        isPinned: input.isPinned ?? known?.isPinned ?? false,
        updatedAt: known && known.text === text ? known.updatedAt : deps.now(),
      };
      deps.store.saveNote({ ...note, removedAt: null });
      deps.onChange();
      return { value: note };
    },

    /** Takes a reminder or a note off the board; it can be brought back for a while. */
    remove(id: string): Result<{ text: string }> {
      const reminder = findReminder(id);
      const note = reminder ? undefined : findNote(id);
      if (reminder) {
        deps.store.saveReminder({ ...reminder, ringingFor: null, snoozedUntil: null, removedAt: deps.now() });
      } else if (note) {
        deps.store.saveNote({ ...note, removedAt: deps.now() });
      } else {
        return NOT_FOUND;
      }
      deps.onChange();
      return { value: { text: (reminder ?? note)!.text } };
    },

    restore(id: string): Result<{ text: string }> {
      const note = deps.store.listNotes().find((entry) => entry.id === id && entry.removedAt !== null);
      const reminder = deps.store.listReminders().find((entry) => entry.id === id && entry.removedAt !== null);
      if (note) {
        deps.store.saveNote({ ...note, removedAt: null });
      } else if (reminder?.repeat && reminder.dueAt !== null) {
        deps.store.saveReminder({ ...reminder, dueAt: findNextTime(reminder.dueAt, reminder.repeat, Math.max(deps.now(), reminder.dueAt - 1)), removedAt: null });
      } else if (reminder?.dueAt && reminder.dueAt > deps.now()) {
        deps.store.saveReminder({ ...reminder, removedAt: null });
      } else {
        return reminder ? { error: 'Giờ nhắc đã qua, hãy đặt lời nhắc mới.' } : NOT_FOUND;
      }
      deps.onChange();
      return { value: { text: (note ?? reminder)!.text } };
    },

    /**
     * Rings what is due. Called every few seconds and at the start, so what was
     * missed while nothing ran rings once then, however often it was missed.
     */
    tick(): void {
      const now = deps.now();
      const rung = deps.store.listReminders().flatMap((reminder) => {
        const isDue = reminder.dueAt !== null && reminder.dueAt <= now;
        const isBack = reminder.snoozedUntil !== null && reminder.snoozedUntil <= now;
        if (reminder.removedAt !== null || (!isDue && !isBack)) {
          return [];
        }
        const ringing = {
          ...reminder,
          ringingFor: isDue ? reminder.dueAt : reminder.snoozedUntil,
          snoozedUntil: null,
          dueAt: isDue ? reminder.repeat && findNextTime(reminder.dueAt!, reminder.repeat, now) : reminder.dueAt,
        };
        deps.store.saveReminder(ringing);
        return [ringing];
      });
      if (rung.length > 0) {
        deps.onChange();
        deps.onRing(rung);
      }
    },

    purge(): void {
      deps.store.purgeRemovedBefore(deps.now() - REMOVED_KEPT_MS);
    },
  };
}
