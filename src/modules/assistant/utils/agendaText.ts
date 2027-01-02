import type { AssistantReminderRepeat } from '@/shared/types';

/** How the agenda writes its days and times; used by AssistantAgendaPanel and AssistantReminderBar. */

const WEEKDAYS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7'];

const twoDigits = (value: number): string => String(value).padStart(2, '0');

/** Midnight of the day `days` after that of `time`, by the calendar. */
export const startOfDay = (time: number, days = 0): number => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
};

/** "15:00" */
export const formatClock = (time: number): string => {
  const date = new Date(time);
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
};

/** "Hôm nay", "Ngày mai", "Thứ 2, 04/01", and with the year when it is another one. */
export const formatDay = (time: number, now: number): string => {
  if (startOfDay(time) === startOfDay(now)) {
    return 'Hôm nay';
  }
  if (startOfDay(time) === startOfDay(now, 1)) {
    return 'Ngày mai';
  }
  const date = new Date(time);
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : `/${date.getFullYear()}`;
  return `${WEEKDAYS[date.getDay()]}, ${twoDigits(date.getDate())}/${twoDigits(date.getMonth() + 1)}${year}`;
};

/** "Hằng ngày", "Thứ 2, Thứ 4 hằng tuần" */
export const describeRepeat = ({ every, weekdays = [] }: AssistantReminderRepeat): string => {
  if (every !== 'week') {
    return { day: 'Hằng ngày', month: 'Hằng tháng', year: 'Hằng năm' }[every];
  }
  // The week starts on Monday here.
  const days = [...weekdays].sort((left, right) => (left || 7) - (right || 7));
  if (days.join() === '1,2,3,4,5') {
    return 'Thứ 2 đến thứ 6';
  }
  return days.length > 0 ? `${days.map((day) => WEEKDAYS[day]).join(', ')} hằng tuần` : 'Hằng tuần';
};

/** What an `<input type="datetime-local">` takes. */
export const toDateTimeInput = (time: number): string => {
  const date = new Date(time);
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}T${formatClock(time)}`;
};
