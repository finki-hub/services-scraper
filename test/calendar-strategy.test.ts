import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CalendarStrategy } from '../src/strategies/CalendarStrategy.js';
import { formatDay, parseCalendar } from '../src/utils/calendar.js';

const cache = vi.hoisted(() => ({ snapshots: new Map<string, string>() }));

vi.mock('../src/utils/cache.js', () => ({
  getSnapshot: (_scraperId: string, key: string) => cache.snapshots.get(key),
  setSnapshot: (_scraperId: string, key: string, value: string) => {
    cache.snapshots.set(key, value);
  },
}));

type Entry = { end: string; id: string; name: string; start: string };

const BEGIN_EVENT = 'BEGIN:VEVENT';
const END_EVENT = 'END:VEVENT';
const STABLE_CHECKS = 5;
const MIDTERMS: Entry = {
  end: '20270117',
  id: 'midterms',
  name: 'Колоквиумска недела',
  start: '20270109',
};
const EXAMS: Entry = {
  end: '20270213',
  id: 'exams',
  name: 'Прва испитна сесија',
  start: '20270118',
};
const DAY_OFF: Entry = {
  end: '20270102',
  id: 'day-off',
  name: 'Неработен ден',
  start: '20270101',
};
const PAST: Entry = {
  end: '20261122',
  id: 'past',
  name: 'Минато',
  start: '20261114',
};
const CALENDAR = [PAST, DAY_OFF, MIDTERMS, EXAMS];

const createCalendar = (entries: Entry[]): string =>
  [
    'BEGIN:VCALENDAR',
    ...entries.flatMap(({ end, id, name, start }) => [
      BEGIN_EVENT,
      `UID:${id}`,
      `SUMMARY:${name}`,
      `DTSTART;VALUE=DATE:${start}`,
      `DTEND;VALUE=DATE:${end}`,
      END_EVENT,
    ]),
    'END:VCALENDAR',
  ].join('\r\n');

// Runs checks as the scraper does and returns the text of each message.
const runChecks = async (
  strategy: CalendarStrategy,
  entries: Entry[],
  count = STABLE_CHECKS + 1,
): Promise<string[]> => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
    const response = new Response(createCalendar(entries));

    return Promise.resolve(response);
  });
  const messages: string[] = [];

  for (let index = 0; index < count; index += 1) {
    const { commit, posts } = await strategy.getChanges({
      cookie: undefined,
      link: 'https://example.test/calendar.ics',
      maxPosts: 20,
      scraperId: 'calendar',
    });
    commit();
    messages.push(...posts.map(({ component }) => JSON.stringify(component)));
  }

  return messages;
};

beforeEach(() => {
  cache.snapshots.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-25T12:00:00Z');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('calendar parsing', () => {
  it('reads folded and escaped text, and makes end dates inclusive', () => {
    const events = parseCalendar(
      [
        BEGIN_EVENT,
        'UID:1',
        String.raw`SUMMARY:Упис\, летен`,
        '  семестар',
        'DTSTART;VALUE=DATE:20270201',
        'DTEND;VALUE=DATE:20270301',
        END_EVENT,
        BEGIN_EVENT,
        'UID:nameless',
        'SUMMARY:',
        'DTSTART;VALUE=DATE:20270201',
        END_EVENT,
        BEGIN_EVENT,
        'UID:2',
        'SUMMARY:Ден на ФИНКИ',
        'DESCRIPTION:BEGIN:VEVENT',
        'DTSTART;TZID="(UTC+01:00) Skopje":20270330T080000',
        'DTEND;TZID="(UTC+01:00) Skopje":20270330T083000',
        'BEGIN:VALARM',
        'SUMMARY:Потсетник',
        'END:VALARM',
        END_EVENT,
        BEGIN_EVENT,
        'UID:3',
        'SUMMARY:Доцна',
        'DTSTART:20270108T233000Z',
        END_EVENT,
      ].join('\r\n'),
    );

    expect(events).toStrictEqual({
      1: {
        end: '2027-02-28',
        name: 'Упис, летен семестар',
        start: '2027-02-01',
      },
      2: { end: '2027-03-30', name: 'Ден на ФИНКИ', start: '2027-03-30' },
      3: { end: '2027-01-09', name: 'Доцна', start: '2027-01-09' },
    });
  });

  it('rejects an empty calendar', () => {
    expect(() => parseCalendar(createCalendar([]))).toThrow(
      'No calendar events',
    );
    expect(() =>
      parseCalendar(createCalendar([{ ...EXAMS, name: '' }])),
    ).toThrow('No calendar events');
  });
});

describe('calendar dates', () => {
  it('adds the day of the week only to dates that exist', () => {
    expect(formatDay('2027-01-09')).toBe('сабота, 09.01.2027');
    expect(formatDay('2027-02-30')).toBe('30.02.2027');
    expect(formatDay('2027-13-01')).toBe('01.13.2027');
  });
});

describe('calendar notifications', () => {
  it('records the calendar silently', async () => {
    vi.setSystemTime('2027-01-05T12:00:00Z');

    await expect(
      runChecks(new CalendarStrategy(), CALENDAR),
    ).resolves.toStrictEqual([]);
  });

  it('announces moved, added and removed events once', async () => {
    const strategy = new CalendarStrategy();
    await runChecks(strategy, CALENDAR, 1);
    const updated = [
      PAST,
      MIDTERMS,
      { ...EXAMS, end: '20270220', start: '20270125' },
      { end: '20270213', id: 'new', name: 'Упис', start: '20270201' },
    ];

    await expect(
      runChecks(strategy, updated, STABLE_CHECKS - 1),
    ).resolves.toStrictEqual([]);

    const messages = await runChecks(strategy, updated, 3);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('https://example.test/calendar.html');
    expect(messages[0]).toContain(
      '**Прва испитна сесија**: ~~понеделник, 18.01.2027 - петок, 12.02.2027~~ → понеделник, 25.01.2027 - петок, 19.02.2027',
    );
    expect(messages[0]).toContain(
      '**Упис**: понеделник, 01.02.2027 - петок, 12.02.2027',
    );
    expect(messages[0]).toContain('**Неработен ден**: петок, 01.01.2027');
    expect(messages[0]).not.toContain('Колоквиумска');
  });

  it('ignores past events and events created again unchanged', async () => {
    const strategy = new CalendarStrategy();
    await runChecks(strategy, CALENDAR, 1);

    await expect(
      runChecks(strategy, [DAY_OFF, { ...MIDTERMS, id: 'again' }, EXAMS]),
    ).resolves.toStrictEqual([]);
  });

  it('announces a removal when another event takes over its ID', async () => {
    const strategy = new CalendarStrategy();
    await runChecks(strategy, CALENDAR, 1);
    const messages = await runChecks(strategy, [
      PAST,
      DAY_OFF,
      { ...EXAMS, id: MIDTERMS.id },
    ]);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('Отстранети датуми');
    expect(messages[0]).toContain('Колоквиумска недела');
    expect(messages[0]).not.toContain('Прва испитна сесија');
  });

  it('waits for the morning with an overdue reminder', async () => {
    await runChecks(new CalendarStrategy(), CALENDAR, 1);
    vi.setSystemTime('2027-01-05T02:00:00Z');

    await expect(
      runChecks(new CalendarStrategy(), CALENDAR),
    ).resolves.toStrictEqual([]);

    vi.setSystemTime('2027-01-05T08:30:00Z');

    await expect(
      runChecks(new CalendarStrategy(), CALENDAR),
    ).resolves.toHaveLength(1);
  });

  it('does not remind in the morning about dates announced that night', async () => {
    const strategy = new CalendarStrategy();
    await runChecks(strategy, CALENDAR, 1);
    vi.setSystemTime('2027-01-01T02:00:00Z');
    const calendar = [
      ...CALENDAR,
      { end: '20270109', id: 'new', name: 'Упис', start: '20270108' },
    ];

    await expect(runChecks(strategy, calendar)).resolves.toHaveLength(1);

    vi.setSystemTime('2027-01-01T10:00:00Z');

    await expect(runChecks(strategy, calendar)).resolves.toStrictEqual([]);
  });

  it('ignores an undone edit', async () => {
    const strategy = new CalendarStrategy();
    await runChecks(strategy, CALENDAR, 1);
    const edited = [PAST, DAY_OFF, MIDTERMS];

    const messages = [
      ...(await runChecks(strategy, edited, STABLE_CHECKS - 1)),
      ...(await runChecks(strategy, CALENDAR, 1)),
      ...(await runChecks(strategy, edited, STABLE_CHECKS - 1)),
    ];

    expect(messages).toStrictEqual([]);
  });

  it('reminds once, a week ahead in the morning, also after a restart', async () => {
    await runChecks(new CalendarStrategy(), CALENDAR, 1);

    vi.setSystemTime('2027-01-02T07:30:00Z');

    await expect(
      runChecks(new CalendarStrategy(), CALENDAR),
    ).resolves.toStrictEqual([]);

    vi.setSystemTime('2027-01-02T08:30:00Z');
    const messages = await runChecks(new CalendarStrategy(), CALENDAR);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('Наскоро започнува');
    expect(messages[0]).toContain(
      '**Колоквиумска недела**: сабота, 09.01.2027 - сабота, 16.01.2027 (<t:1799449200:R>)',
    );
    expect(messages[0]).not.toContain('Прва испитна сесија');

    await expect(
      runChecks(new CalendarStrategy(), CALENDAR),
    ).resolves.toStrictEqual([]);
  });

  it('does not remind about days off', async () => {
    vi.setSystemTime('2026-12-20T12:00:00Z');
    await runChecks(new CalendarStrategy(), CALENDAR, 1);
    vi.setSystemTime('2026-12-30T12:00:00Z');

    await expect(
      runChecks(new CalendarStrategy(), CALENDAR),
    ).resolves.toStrictEqual([]);
  });

  it('does not remind about an event it has just announced', async () => {
    const strategy = new CalendarStrategy();
    await runChecks(strategy, CALENDAR, 1);
    const messages = await runChecks(strategy, [
      ...CALENDAR,
      { end: '20261230', id: 'new', name: 'Упис', start: '20261228' },
    ]);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('Додадени датуми');
    expect(messages[0]).not.toContain('Наскоро');
  });
});
