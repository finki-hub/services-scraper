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
const PROPERTY_REGEX = /^(?<name>[A-Z-]+)(?:;[^:]*)?:(?<value>.*)$/u;
const DATE_REGEX = /^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})(?<time>T)?/u;
const ESCAPE_REGEX = /\\(?<character>[,;\\n])/giu;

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

  return groups === undefined
    ? undefined
    : {
        date: `${groups['year']}-${groups['month']}-${groups['day']}`,
        isAllDay: groups['time'] === undefined,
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
    if (line === 'END:VEVENT') break;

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
    .split('BEGIN:VEVENT')
    .slice(1);

  // An empty calendar is more likely a problem than a removal of every event.
  if (blocks.length === 0) {
    throw new Error('No calendar events');
  }

  // An event without a name says nothing to readers.
  return Object.fromEntries(
    blocks
      .map((block) => parseEvent(block))
      .filter(([, { name }]) => name !== ''),
  );
};

export const toEventKey = ({ end, name, start }: CalendarEvent): string =>
  JSON.stringify([start, end, name]);

const compareStart = (left: CalendarEvent, right: CalendarEvent): number => {
  if (left.start < right.start) return -1;

  return left.start > right.start ? 1 : 0;
};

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

  for (const [id, event] of Object.entries(current)) {
    if (previousKeys.has(toEventKey(event))) continue;

    const known = previous[id];

    if (known === undefined || currentKeys.has(toEventKey(known))) {
      if (event.end >= today) added.push(event);
    } else if (event.end >= today || known.end >= today) {
      changed.push({ current: event, previous: known });
    }
  }

  for (const [id, event] of Object.entries(previous)) {
    if (
      event.end >= today &&
      !Object.hasOwn(current, id) &&
      !currentKeys.has(toEventKey(event))
    ) {
      removed.push(event);
    }
  }

  return {
    added: added.toSorted(compareStart),
    changed: changed.toSorted((left, right) =>
      compareStart(left.current, right.current),
    ),
    removed: removed.toSorted(compareStart),
  };
};
