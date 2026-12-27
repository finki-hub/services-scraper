import { z } from 'zod';

export const CalendarEventSchema = z.object({
  // Inclusive ISO dates, which sort and compare as text.
  end: z.string(),
  name: z.string(),
  start: z.string(),
});

export type CalendarDiff = {
  added: CalendarEvent[];
  changed: Array<{ current: CalendarEvent; previous: CalendarEvent }>;
  removed: CalendarEvent[];
};
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;
export type CalendarEvents = Record<string, CalendarEvent>;

const FOLDED_LINE_REGEX = /\r?\n[\t ]/gu;
const LINE_REGEX = /\r?\n/u;
const EVENT_REGEX = /^BEGIN:VEVENT\r?$/mu;
const PROPERTY_REGEX =
  /^(?<name>[A-Z-]+)(?:;(?:[^":]|"[^"]*")*)?:(?<value>.*)$/u;
// The end of the event, or a reminder inside it with its own properties.
const COMPONENT_REGEX = /^(?:BEGIN|END):/u;
const DATE_REGEX =
  /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})(?:T(?<hour>\d{2})(?<minute>\d{2})\d{2}(?<utc>Z)?)?$/u;
const ESCAPE_REGEX = /\\(?<character>[,;\\n])/giu;

// The Swedish format is the ISO one.
const dateFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Skopje',
});

export const toLocalDate = (time: Date | number): string =>
  dateFormat.format(time);

const timeFormat = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'Europe/Skopje',
});

const getOffset = (time: number): number =>
  // eslint-disable-next-line unicorn/prefer-temporal -- Temporal is unavailable in the supported Node runtime
  Date.parse(`${timeFormat.format(time).replace(' ', 'T')}Z`) - time;

// How far away a local date and time is, which Discord keeps up to date.
export const formatCountdown = (
  date: string,
  time: string,
): string | undefined => {
  const text = `${date}T${time}:00.000Z`;
  // eslint-disable-next-line unicorn/prefer-temporal -- Temporal is unavailable in the supported Node runtime
  const localTime = Date.parse(text);

  // A day that does not exist can be read as one in the next month.
  if (
    Number.isNaN(localTime) ||
    // eslint-disable-next-line unicorn/prefer-temporal -- Temporal is unavailable in the supported Node runtime
    new Date(localTime).toISOString() !== text
  ) {
    return undefined;
  }

  // The clocks may change between the first guess and the actual time.
  const guess = localTime - getOffset(localTime);
  const seconds = (localTime - getOffset(guess)) / 1_000;

  return `<t:${seconds}:R>`;
};

const weekdayFormat = new Intl.DateTimeFormat('mk-MK', {
  timeZone: 'UTC',
  weekday: 'long',
});

// An ISO date as it is written in Macedonian, with its day of the week.
export const formatDay = (date: string): string => {
  const text = date.split('-').toReversed().join('.');
  // eslint-disable-next-line unicorn/prefer-temporal -- Temporal is unavailable in the supported Node runtime
  const time = Date.parse(`${date}T00:00:00.000Z`);

  // A day that does not exist can be read as one in the next month.
  return Number.isNaN(time) ||
    // eslint-disable-next-line unicorn/prefer-temporal -- Temporal is unavailable in the supported Node runtime
    new Date(time).toISOString().slice(0, 10) !== date
    ? text
    : `${weekdayFormat.format(time)}, ${text}`;
};

export const addDays = (date: string, days: number): string => {
  // eslint-disable-next-line unicorn/prefer-temporal -- Temporal is unavailable in the supported Node runtime
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);

  return result.toISOString().slice(0, 10);
};

const parseDate = (
  value = '',
): undefined | { date: string; isAllDay: boolean } => {
  const groups = DATE_REGEX.exec(value)?.groups;

  if (groups === undefined) return undefined;

  const { day, hour, minute, month, utc, year } = groups;
  const date = `${year}-${month}-${day}`;

  return {
    date:
      utc === undefined
        ? date
        : // eslint-disable-next-line unicorn/prefer-temporal -- Temporal is unavailable in the supported Node runtime
          toLocalDate(new Date(`${date}T${hour}:${minute}:00Z`)),
    isAllDay: hour === undefined,
  };
};

const unescapeText = (text: string): string =>
  text
    .replaceAll(ESCAPE_REGEX, (_, character: string) =>
      character.toLowerCase() === 'n' ? ' ' : character,
    )
    .replaceAll(/\s+/gu, ' ')
    .trim();

const parseEvent = (block: string): [string, CalendarEvent] => {
  const properties = new Map<string, string>();

  for (const line of block.split(LINE_REGEX)) {
    if (COMPONENT_REGEX.test(line)) break;

    const groups = PROPERTY_REGEX.exec(line)?.groups;

    if (groups !== undefined) {
      properties.set(groups['name'] ?? '', groups['value'] ?? '');
    }
  }

  const id = properties.get('UID');
  const start = parseDate(properties.get('DTSTART'));

  if (id === undefined || start === undefined) {
    throw new Error('Invalid calendar event');
  }

  const name = unescapeText(properties.get('SUMMARY') ?? '');
  const end = parseDate(properties.get('DTEND')) ?? start;
  // The end date of an event that lasts whole days is the day after it.
  const lastDate =
    end.isAllDay && end.date > start.date ? addDays(end.date, -1) : end.date;

  return [id, { end: lastDate, name, start: start.date }];
};

export const parseCalendar = (text: string): CalendarEvents => {
  const blocks = text
    .replaceAll(FOLDED_LINE_REGEX, '')
    .split(EVENT_REGEX)
    .slice(1);

  // An event without a name says nothing to readers.
  const events = blocks
    .map((block) => parseEvent(block))
    .filter(([, { name }]) => name !== '');

  // An empty calendar is more likely a problem than a removal of every event.
  if (events.length === 0) {
    throw new Error('No calendar events');
  }

  return Object.fromEntries(events);
};

export const toEventKey = ({ end, name, start }: CalendarEvent): string =>
  JSON.stringify([start, end, name]);

const compareText = (left: string, right: string): number => {
  if (left < right) return -1;

  return left > right ? 1 : 0;
};

// Keys begin with the start date.
export const compareEvents = (
  left: CalendarEvent,
  right: CalendarEvent,
): number => compareText(toEventKey(left), toEventKey(right));

// Compares the events that have not ended before today. An event that was
// deleted and created again unchanged is not a change.
export const diffCalendar = (
  previous: CalendarEvents,
  current: CalendarEvents,
  today: string,
): CalendarDiff => {
  const previousKeys = new Set(Object.values(previous).map(toEventKey));
  const currentKeys = new Set(Object.values(current).map(toEventKey));
  const added: CalendarEvent[] = [];
  const changed: CalendarDiff['changed'] = [];
  const removed: CalendarEvent[] = [];
  const changedIds = new Set<string>();

  for (const [id, event] of Object.entries(current)) {
    if (previousKeys.has(toEventKey(event))) continue;

    const known = previous[id];

    if (known === undefined || currentKeys.has(toEventKey(known))) {
      if (event.end >= today) added.push(event);
    } else if (event.end >= today || known.end >= today) {
      changed.push({ current: event, previous: known });
      changedIds.add(id);
    }
  }

  for (const [id, event] of Object.entries(previous)) {
    if (
      event.end >= today &&
      !changedIds.has(id) &&
      !currentKeys.has(toEventKey(event))
    ) {
      removed.push(event);
    }
  }

  return {
    added: added.toSorted(compareEvents),
    changed: changed.toSorted(
      (left, right) =>
        compareEvents(left.current, right.current) ||
        compareEvents(left.previous, right.previous),
    ),
    removed: removed.toSorted(compareEvents),
  };
};
