import { Bell, CalendarDays, Pin, PinOff, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { useAssistant } from '@/modules/assistant/context/AssistantProvider';
import { describeRepeat, formatClock, formatDay, startOfDay, toDateTimeInput } from '@/modules/assistant/utils/agendaText';
import { toServerTimeMs } from '@/shared/serverClock';
import type { AssistantAgenda, AssistantEvent, AssistantNote, AssistantReminder, AssistantReminderRepeat } from '@/shared/types';
import { Button, Input } from '@/shared/ui';
import { cn } from '@/shared/utils';

const CLOCK_REFRESH_MS = 30_000;
/** Days shown one by one; whatever comes after them is under one heading. */
const LISTED_DAYS = 7;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const MAX_TEXT_CHARS = 2000;
/** How long a first press on the bin waits for the second. */
const CONFIRM_MS = 4000;

/** 16 px on a phone: with less, it zooms in on a field that is typed in. */
const FIELD_CLASS = 'h-11 text-base sm:h-9 sm:text-sm';
const ICON_BUTTON_CLASS = 'h-11 w-11 flex-shrink-0 sm:h-8 sm:w-8';

const REPEATS: Array<AssistantReminderRepeat | null> = [
  null, { every: 'day' }, { every: 'week', weekdays: [1, 2, 3, 4, 5] }, { every: 'week' }, { every: 'month' }, { every: 'year' },
];
const describeChoice = (repeat: AssistantReminderRepeat | null) => (repeat ? describeRepeat(repeat) : 'Không lặp');

/** The time at which the user hears of it next. */
const readTime = (reminder: AssistantReminder): number =>
  Math.min(reminder.ringingFor ?? Infinity, reminder.snoozedUntil ?? Infinity, reminder.dueAt ?? Infinity);

type AgendaEntry = { time: number; reminder: AssistantReminder } | { time: number; event: AssistantEvent };

/** Everything still to come and what was there earlier today, by day. */
function groupByDay({ reminders, events }: AssistantAgenda, now: number): Array<{ title: string; entries: AgendaEntry[]; isLater: boolean }> {
  const today = startOfDay(now);
  const end = startOfDay(now, LISTED_DAYS);
  const entries: AgendaEntry[] = [
    ...reminders.map((reminder) => ({ time: readTime(reminder), reminder })),
    // One that began before today, such as a holiday, is still going on today.
    ...(events ?? []).filter((event) => (event.endAt ?? event.startAt + 1) > today).map((event) => ({ time: Math.max(event.startAt, today), event })),
  ].sort((left, right) => left.time - right.time);

  const groups: ReturnType<typeof groupByDay> = [];
  for (const entry of entries) {
    const isLater = entry.time >= end;
    // A reminder of yesterday that was not answered belongs to now.
    const title = isLater ? 'Sau đó' : formatDay(Math.max(entry.time, today), now);
    const last = groups.at(-1);
    if (last?.title === title) {
      last.entries.push(entry);
    } else {
      groups.push({ title, entries: [entry], isLater });
    }
  }
  return groups;
}

/** Nothing is asked in a dialog: the second press on the same button does it. */
function RemoveButton({ label, disabled, onRemove }: { label: string; disabled: boolean; onRemove: () => void }) {
  // Pressed once; forgotten after a while, so a stray press later does nothing.
  const [isAsking, setIsAsking] = useState(false);
  useEffect(() => {
    if (!isAsking) {
      return undefined;
    }
    const timer = setTimeout(() => setIsAsking(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [isAsking]);

  return isAsking ? (
    <Button variant="destructive" size="sm" className="h-11 flex-shrink-0 sm:h-8" disabled={disabled} onClick={onRemove}>Bỏ?</Button>
  ) : (
    <Button
      variant="ghost"
      size="icon"
      className={ICON_BUTTON_CLASS}
      aria-label={`Bỏ: ${label}`}
      title="Bỏ"
      disabled={disabled}
      onClick={() => setIsAsking(true)}
    >
      <Trash2 />
    </Button>
  );
}

function FormButtons({ canSave, onCancel }: { canSave: boolean; onCancel: () => void }) {
  return (
    <div className="flex gap-2">
      <Button type="submit" size="sm" className="h-11 sm:h-9" disabled={!canSave}>Lưu</Button>
      <Button type="button" variant="ghost" size="sm" className="h-11 sm:h-9" onClick={onCancel}>Hủy</Button>
    </div>
  );
}

function ReminderForm({ reminder, connected, onSave, onCancel }: {
  /** Null for a new one. */
  reminder: AssistantReminder | null;
  connected: boolean;
  onSave: (reminder: { text: string; dueAt: number; repeat: AssistantReminderRepeat | null }) => void;
  onCancel: () => void;
}) {
  // What is being typed, kept until it is saved or given up.
  const [text, setText] = useState(reminder?.text ?? '');
  // As the field writes it. A new one starts at the next full hour.
  const [time, setTime] = useState(() => toDateTimeInput(
    reminder?.dueAt ?? reminder?.snoozedUntil ?? reminder?.ringingFor ?? Math.ceil((Date.now() + MINUTE_MS) / HOUR_MS) * HOUR_MS,
  ));
  // Days the assistant chose can be others than those offered here, and must survive a change of the words.
  const own = reminder?.repeat ?? null;
  const choices = REPEATS.some((repeat) => describeChoice(repeat) === describeChoice(own)) ? REPEATS : [...REPEATS, own];
  const [choice, setChoice] = useState(() => choices.findIndex((repeat) => describeChoice(repeat) === describeChoice(own)));
  // Said only after an attempt to save.
  const [isPast, setIsPast] = useState(false);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const dueAt = new Date(time).getTime();
    const repeat = choices[choice];
    if (!repeat && dueAt < toServerTimeMs(Date.now()) - MINUTE_MS) {
      setIsPast(true);
      return;
    }
    onSave({ text: text.trim(), dueAt, repeat: repeat && { every: repeat.every, ...(repeat.weekdays ? { weekdays: repeat.weekdays } : {}) } });
  };

  return (
    <form className="space-y-2 rounded-md border border-border/50 p-3" onSubmit={handleSubmit}>
      <Input
        autoFocus
        className={FIELD_CLASS}
        aria-label="Nhắc việc gì"
        placeholder="Nhắc việc gì"
        maxLength={MAX_TEXT_CHARS}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Input
          type="datetime-local"
          className={cn(FIELD_CLASS, 'min-w-0 flex-1 basis-48')}
          aria-label="Lúc"
          value={time}
          onChange={(event) => {
            setTime(event.target.value);
            setIsPast(false);
          }}
        />
        <select
          aria-label="Lặp lại"
          className="h-11 min-w-0 flex-1 basis-32 rounded-md border border-input bg-background px-3 text-base text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring sm:h-9 sm:text-sm"
          value={choice}
          onChange={(event) => {
            setChoice(Number(event.target.value));
            setIsPast(false);
          }}
        >
          {choices.map((repeat, index) => <option key={describeChoice(repeat)} value={index}>{describeChoice(repeat)}</option>)}
        </select>
      </div>
      {isPast && <p role="alert" className="text-xs text-destructive">Giờ đó đã qua rồi.</p>}
      <FormButtons canSave={connected && text.trim() !== '' && !Number.isNaN(new Date(time).getTime())} onCancel={onCancel} />
    </form>
  );
}

function NoteForm({ note, connected, onSave, onCancel }: {
  /** Null for a new one. */
  note: AssistantNote | null;
  connected: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  // What is being typed, kept until it is saved or given up.
  const [text, setText] = useState(note?.text ?? '');
  return (
    <form
      className="space-y-2 rounded-md border border-border/50 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(text.trim());
      }}
    >
      <textarea
        autoFocus
        rows={4}
        aria-label="Ghi chú"
        placeholder="Ghi chú"
        maxLength={MAX_TEXT_CHARS}
        className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-base focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring sm:text-sm"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <FormButtons canSave={connected && text.trim() !== ''} onCancel={onCancel} />
    </form>
  );
}

function SectionHeader({ title, addLabel, disabled, onAdd }: { title: string; addLabel: string; disabled: boolean; onAdd: () => void }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      <Button variant="ghost" size="icon" className={ICON_BUTTON_CLASS} aria-label={addLabel} title={addLabel} disabled={disabled} onClick={onAdd}>
        <Plus />
      </Button>
    </div>
  );
}

function AgendaRow({ time, icon, isOver, children }: { time: string; icon: ReactNode; isOver?: boolean; children: ReactNode }) {
  return (
    <li className={cn('flex items-start gap-2', isOver && 'opacity-50')}>
      <span className="flex w-16 flex-shrink-0 items-center gap-1.5 py-3 text-xs tabular-nums text-muted-foreground sm:py-1.5">
        {icon}
        {time}
      </span>
      {children}
    </li>
  );
}

/** What can be pressed to change it. */
const TEXT_BUTTON_CLASS = 'min-w-0 flex-1 rounded-sm py-2.5 text-left text-sm [overflow-wrap:anywhere] hover:text-primary sm:py-1';

/** Rendered by AssistantPage on its board: the user's reminders together with the appointments of their calendar, and their notes. */
export default function AssistantAgendaPanel() {
  const { state, connected, setReminder, saveNote, removeAgendaItem } = useAssistant();
  // The reminder or note whose form is open; one at a time, so nothing half typed is left behind unseen.
  const [openForm, setOpenForm] = useState<string | 'new-reminder' | 'new-note' | null>(null);
  // Moves "today" and what is over on by itself.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const agenda = state?.agenda;
  if (!agenda) {
    return null;
  }

  const closeForm = () => setOpenForm(null);
  const reminderForm = (reminder: AssistantReminder | null) => (
    <ReminderForm
      reminder={reminder}
      connected={connected}
      onCancel={closeForm}
      onSave={(values) => {
        setReminder({ ...(reminder ? { id: reminder.id } : {}), ...values });
        closeForm();
      }}
    />
  );
  const noteForm = (note: AssistantNote | null) => (
    <NoteForm
      note={note}
      connected={connected}
      onCancel={closeForm}
      onSave={(text) => {
        saveNote({ ...(note ? { id: note.id } : {}), text, isPinned: note?.isPinned ?? false });
        closeForm();
      }}
    />
  );

  const showReminder = (reminder: AssistantReminder, time: number, isLater: boolean) => {
    if (openForm === reminder.id) {
      return <li key={reminder.id}>{reminderForm(reminder)}</li>;
    }
    const notes = [
      isLater && formatDay(time, now),
      reminder.ringingFor !== null && 'Đang nhắc',
      reminder.ringingFor === null && reminder.snoozedUntil !== null && 'Nhắc lại',
      reminder.repeat && describeRepeat(reminder.repeat),
    ].filter(Boolean).join(' · ');
    return (
      <AgendaRow key={reminder.id} time={formatClock(time)} icon={<Bell className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />}>
        <button type="button" className={TEXT_BUTTON_CLASS} title="Sửa" onClick={() => setOpenForm(reminder.id)}>
          {reminder.text}
          {notes && <span className="block text-xs text-muted-foreground">{notes}</span>}
        </button>
        <RemoveButton label={reminder.text} disabled={!connected} onRemove={() => removeAgendaItem(reminder.id)} />
      </AgendaRow>
    );
  };
  const showEvent = (event: AssistantEvent, isLater: boolean) => {
    const notes = [
      isLater && formatDay(event.startAt, now),
      !event.isAllDay && event.endAt !== null && `đến ${formatClock(event.endAt)}`,
      event.location,
    ].filter(Boolean).join(' · ');
    return (
      <AgendaRow
        key={event.id}
        time={event.isAllDay ? 'Cả ngày' : formatClock(event.startAt)}
        icon={<CalendarDays className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />}
        isOver={(event.endAt ?? event.startAt + HOUR_MS) < now}
      >
        <p className="min-w-0 flex-1 py-2.5 text-sm [overflow-wrap:anywhere] sm:py-1">
          {event.title}
          {notes && <span className="block text-xs text-muted-foreground">{notes}</span>}
        </p>
      </AgendaRow>
    );
  };

  const days = groupByDay(agenda, now);
  return (
    <>
      <section className="space-y-2">
        <SectionHeader title="Lịch" addLabel="Thêm lời nhắc" disabled={!connected} onAdd={() => setOpenForm('new-reminder')} />
        {openForm === 'new-reminder' && reminderForm(null)}
        {days.length === 0 && openForm !== 'new-reminder' && (
          <p className="text-xs text-muted-foreground">Chưa có gì. Bấm + hoặc bảo trợ lý: “3 giờ chiều nhắc tôi gọi khách”.</p>
        )}
        {days.map(({ title, entries, isLater }) => (
          <div key={title}>
            <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
            <ul>
              {entries.map((entry) => ('event' in entry ? showEvent(entry.event, isLater) : showReminder(entry.reminder, entry.time, isLater)))}
            </ul>
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <SectionHeader title="Ghi chú" addLabel="Thêm ghi chú" disabled={!connected} onAdd={() => setOpenForm('new-note')} />
        {openForm === 'new-note' && noteForm(null)}
        <ul className="space-y-1">
          {agenda.notes.map((note) => (openForm === note.id ? <li key={note.id}>{noteForm(note)}</li> : (
            <li key={note.id} className={cn('flex items-start gap-1 rounded-md', note.isPinned && 'bg-muted/60 pl-2')}>
              <button type="button" className={cn(TEXT_BUTTON_CLASS, 'whitespace-pre-wrap')} title="Sửa" onClick={() => setOpenForm(note.id)}>{note.text}</button>
              <Button
                variant="ghost"
                size="icon"
                className={ICON_BUTTON_CLASS}
                aria-label={`${note.isPinned ? 'Bỏ ghim' : 'Ghim'}: ${note.text}`}
                title={note.isPinned ? 'Bỏ ghim' : 'Ghim'}
                disabled={!connected}
                onClick={() => saveNote({ id: note.id, text: note.text, isPinned: !note.isPinned })}
              >
                {note.isPinned ? <PinOff /> : <Pin />}
              </Button>
              <RemoveButton label={note.text} disabled={!connected} onRemove={() => removeAgendaItem(note.id)} />
            </li>
          )))}
        </ul>
      </section>
    </>
  );
}
