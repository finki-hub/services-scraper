import { strToU8, zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StrategyResult } from '../src/lib/Scraper.js';

import { ExamsStrategy } from '../src/strategies/ExamsStrategy.js';
import { parseExamSpreadsheet } from '../src/utils/exam-spreadsheet.js';

const cache = vi.hoisted(() => ({ snapshots: new Map<string, string>() }));

vi.mock('../src/utils/cache.js', () => ({
  getSnapshot: (_scraperId: string, key: string) => cache.snapshots.get(key),
  setSnapshot: (_scraperId: string, key: string, value: string) => {
    cache.snapshots.set(key, value);
  },
}));

type Cells = Record<string, number | string>;
type SheetFixture = { cells: Cells; merges?: string[]; name: string };

const LINK = 'https://files.sharepoint.com/:x:/g/exams';
const TARGET = 'https://files.sharepoint.com/exams.xlsx';
const TITLE = 'Winter exams';
const NOTICE_BOARD_URL = 'https://finki.ukim.mk/announcements/';
const LIST_NAME = 'По договор';
const LISTED_SUBJECT = 'Визуелизација';
const REMOVED_HEADING = 'Отстранети испити';
const STABLE_CHECKS = 5;
const UNPLACED_REGEX = /,"unplaced":\[[^\]]*\]/u;
const HIDDEN_REGEX = /\+ уште \d+ промени/u;

const createCard = (link: string) =>
  `<a class="schedule-card" href="${link}"><span class="schedule-card__heading">${TITLE}</span></a>`;

const escapeXml = (text: string) => text.replaceAll('&', '&amp;');

const createWorkbook = (sheets: SheetFixture[]): Uint8Array<ArrayBuffer> => {
  const strings: string[] = [];
  const files: Record<string, Uint8Array> = {};

  for (const [index, { cells, merges = [] }] of sheets.entries()) {
    const cellXml = Object.entries(cells)
      .map(([reference, value]) => {
        if (typeof value === 'number') {
          return `<c r="${reference}"><v>${value}</v></c>`;
        }

        strings.push(value);

        return `<c r="${reference}" t="s"><v>${strings.length - 1}</v></c>`;
      })
      .join('');
    const mergeXml = merges.map((ref) => `<mergeCell ref="${ref}"/>`).join('');

    files[`xl/worksheets/sheet${index}.xml`] = strToU8(
      `<worksheet><sheetData><row>${cellXml}</row></sheetData><mergeCells>${mergeXml}</mergeCells></worksheet>`,
    );
  }

  const sheetXml = sheets
    .map(({ name }, index) => `<sheet name="${name}" r:id="r${index}"/>`)
    .join('');
  const relationXml = sheets
    .map(
      (_, index) =>
        `<Relationship Id="r${index}" Target="worksheets/sheet${index}.xml"/>`,
    )
    .join('');
  const stringXml = strings
    .map(
      (text) =>
        `<si><r><t>${escapeXml(text)}</t></r><rPh><t>ignored</t></rPh></si>`,
    )
    .join('');

  files['xl/workbook.xml'] = strToU8(
    `<workbook><sheets>${sheetXml}</sheets></workbook>`,
  );
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    `<Relationships>${relationXml}</Relationships>`,
  );
  files['xl/sharedStrings.xml'] = strToU8(`<sst>${stringXml}</sst>`);

  return new Uint8Array(zipSync(files));
};

const createDay = (cells: Cells = {}, merges: string[] = []): SheetFixture => ({
  cells: {
    A1: '15.01.2027 (Петок)',
    A3: 8 / 24,
    A4: 8.5 / 24,
    A5: 9 / 24,
    B2: 'лаб. 2',
    C2: 'лаб. 13',
    E2: '117',
    ...cells,
  },
  merges: ['A1:E1', 'C2:D2', ...merges],
  name: '15.01.2027',
});

const PHYSICS = createDay({ B3: 'Физика' }, ['B3:B4']);

const mockSite = (
  file: Uint8Array<ArrayBuffer>,
  { link = LINK, target = TARGET } = {},
) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : input.toString();

    if (url === NOTICE_BOARD_URL) {
      return Promise.resolve(new Response(createCard(link)));
    }

    if (url === `${LINK}?download=1`) {
      return Promise.resolve(
        new Response(null, {
          headers: {
            location: target,
            'set-cookie': 'FedAuth=token; path=/; HttpOnly',
          },
          status: 302,
        }),
      );
    }

    return Promise.resolve(
      new Headers(init?.headers).get('cookie') === 'FedAuth=token'
        ? new Response(file)
        : new Response('403 FORBIDDEN', { status: 403 }),
    );
  });

const check = (strategy: ExamsStrategy): Promise<StrategyResult> =>
  strategy.getChanges({
    cookie: undefined,
    link: 'ignored',
    maxPosts: 20,
    scraperId: 'exams',
  });

// Runs checks as the scraper does and returns the number of posts in each.
const runChecks = async (
  strategy: ExamsStrategy,
  sheets: SheetFixture[],
  count: number,
) => {
  mockSite(createWorkbook(sheets));
  const counts: number[] = [];
  let text = '';

  for (let index = 0; index < count; index += 1) {
    const result = await check(strategy);
    result.commit();
    counts.push(result.posts.length);
    text += JSON.stringify(result.posts.map(({ component }) => component));
  }

  return { counts, text };
};

beforeEach(() => {
  vi.restoreAllMocks();
  cache.snapshots.clear();
});

describe('exam spreadsheet parsing', () => {
  it('reads dates, times and rooms from merged cells', () => {
    const { exams } = parseExamSpreadsheet(
      createWorkbook([
        createDay(
          {
            B3: 'Физика',
            B5: '.',
            C3: 'Веб  програмирање & дизајн',
            E3: 'Физика',
            Y3: '1 година',
          },
          ['B3:B4', 'C3:D5', 'E3:E4'],
        ),
        { cells: { A1: LISTED_SUBJECT, C9: ',' }, name: LIST_NAME },
      ]),
    );

    expect(exams).toHaveLength(3);
    expect(exams).toStrictEqual(
      expect.arrayContaining([
        {
          date: '15.01.2027 (Петок)',
          rooms: ['117', 'лаб. 2'],
          subject: 'Физика',
          time: '08:00 - 09:00',
        },
        {
          date: '15.01.2027 (Петок)',
          rooms: ['лаб. 13'],
          subject: 'Веб програмирање & дизајн',
          time: '08:00 - 09:30',
        },
        {
          date: LIST_NAME,
          rooms: [],
          subject: LISTED_SUBJECT,
          time: '',
        },
      ]),
    );
  });

  it('does not guess when a sheet has an unknown layout', () => {
    const { exams } = parseExamSpreadsheet(
      createWorkbook([PHYSICS, { cells: { B7: 'Физика' }, name: 'Нов' }]),
    );

    expect(exams).toBeUndefined();
  });

  it('ignores a note next to a listed subject', () => {
    const { exams } = parseExamSpreadsheet(
      createWorkbook([
        PHYSICS,
        {
          cells: { A1: LISTED_SUBJECT, B1: 'нема колоквиум' },
          name: LIST_NAME,
        },
      ]),
    );

    expect(exams?.map(({ subject }) => subject).toSorted()).toStrictEqual([
      LISTED_SUBJECT,
      'Физика',
    ]);
  });

  it('does not ignore a date next to a listed subject', () => {
    const { exams } = parseExamSpreadsheet(
      createWorkbook([
        PHYSICS,
        {
          cells: { A1: LISTED_SUBJECT, B1: '20 јануари во 10:00' },
          name: LIST_NAME,
        },
      ]),
    );

    expect(exams).toBeUndefined();
  });

  it('ignores a stray note below the table', () => {
    const { exams, unplaced } = parseExamSpreadsheet(
      createWorkbook([createDay({ B3: 'Физика', B9: 'з' })]),
    );

    expect(exams).toHaveLength(1);
    expect(unplaced).toStrictEqual(['з']);
  });

  it('uses the slot length of the table for its last row', () => {
    const { exams } = parseExamSpreadsheet(
      createWorkbook([
        createDay({ A4: 8.25 / 24, A5: 8.5 / 24, B5: 'Физика' }),
      ]),
    );

    expect(exams?.[0]?.time).toBe('08:30 - 08:45');
  });

  it('ignores a duplicated sheet', () => {
    const { exams } = parseExamSpreadsheet(createWorkbook([PHYSICS, PHYSICS]));

    expect(exams).toHaveLength(1);
  });

  it('ignores merged ranges outside the limits of Excel', () => {
    const { exams } = parseExamSpreadsheet(
      createWorkbook([createDay({ B3: 'Физика' }, ['B2:ZZZZZZZZ2'])]),
    );

    expect(exams?.[0]?.rooms).toStrictEqual(['лаб. 2']);
  });

  it('notices a longer exam in an unknown layout', () => {
    const unknown = { cells: { B7: 'Физика' }, name: 'Нов' };
    const short = createWorkbook([{ ...unknown, merges: ['B7:B8'] }]);
    const long = createWorkbook([{ ...unknown, merges: ['B7:B9'] }]);

    expect(parseExamSpreadsheet(short).text).not.toBe(
      parseExamSpreadsheet(long).text,
    );
  });

  it('rejects a file that is not a spreadsheet', () => {
    expect(() => parseExamSpreadsheet(strToU8('<html></html>'))).toThrow(
      'invalid zip data',
    );
  });
});

describe('exam change notifications', () => {
  it('records a new spreadsheet silently', async () => {
    const { counts } = await runChecks(new ExamsStrategy(), [PHYSICS], 7);

    expect(counts).toStrictEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('shows the room of an exam that only changes its time', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [PHYSICS], 1);
    const { text } = await runChecks(
      strategy,
      [createDay({ B4: 'Физика' })],
      7,
    );

    expect(text).toContain('08:30 - 09:00; простории: лаб. 2');
  });

  it('announces a change once, after it has settled', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [PHYSICS], 1);
    const { counts, text } = await runChecks(
      strategy,
      [createDay({ E4: 'Физика' })],
      7,
    );

    expect(counts).toStrictEqual([0, 0, 0, 0, 1, 0, 0]);
    expect(text).toContain('Изменети испити');
    expect(text).toContain(
      '~~15.01.2027 (Петок), 08:00 - 09:00~~ → 15.01.2027 (Петок), 08:30 - 09:00',
    );
    expect(text).toContain('додадени простории: 117');
    expect(text).toContain('отстранети простории: лаб. 2');
  });

  it('restarts the wait on every further edit and ignores undone ones', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [PHYSICS], 1);
    const first = await runChecks(
      strategy,
      [createDay({ B3: 'Физ' })],
      STABLE_CHECKS - 1,
    );
    const second = await runChecks(
      strategy,
      [createDay({ B3: 'Физика 2' })],
      STABLE_CHECKS - 1,
    );
    const undone = await runChecks(strategy, [PHYSICS], STABLE_CHECKS + 1);

    expect([...first.counts, ...second.counts, ...undone.counts]).not.toContain(
      1,
    );
  });

  it('lists added and removed exams', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [PHYSICS], 1);
    const { text } = await runChecks(
      strategy,
      [createDay({ B3: 'Веројатност' })],
      STABLE_CHECKS,
    );

    expect(text).toContain('Додадени испити');
    expect(text).toContain('Веројатност');
    expect(text).toContain(REMOVED_HEADING);
    expect(text).toContain('Физика');
  });

  it('does not call an exam removed while it has other slots', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [createDay({ B3: 'Физика', E4: 'Физика' })], 1);
    const { text } = await runChecks(
      strategy,
      [createDay({ B3: 'Физика' })],
      STABLE_CHECKS,
    );

    expect(text).toContain('Изменети испити');
    expect(text).toContain(
      'отстранет термин: 15.01.2027 (Петок), 08:30 - 09:00, 117',
    );
    expect(text).not.toContain(REMOVED_HEADING);
  });

  it('lists merged slots of an exam as one change', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [createDay({ B3: 'Физика', B4: 'Физика' })], 1);
    const { text } = await runChecks(strategy, [PHYSICS], STABLE_CHECKS);

    expect(text.match(/отстранет термин/gu)).toHaveLength(2);
    expect(text).toContain(
      'додаден термин: 15.01.2027 (Петок), 08:00 - 09:00, лаб. 2',
    );
    expect(text).not.toContain('Додадени испити');
    expect(text).not.toContain(REMOVED_HEADING);
  });

  it('notices an exam moved next to the table', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [PHYSICS], 1);
    const { counts, text } = await runChecks(
      strategy,
      [createDay({ B5: 'Веројатност', Y3: '1 година', Y5: 'Физика' })],
      STABLE_CHECKS + 1,
    );

    expect(counts).toStrictEqual([0, 0, 0, 0, 1, 0]);
    expect(text).toContain('надвор од табелата, без доделена просторија');
    expect(text).not.toContain(REMOVED_HEADING);
    expect(text).not.toContain('година');
  });

  it.each([true, false])(
    'does not call a label next to the table a moved exam (recorded: %s)',
    async (isRecorded) => {
      const strategy = new ExamsStrategy();
      const label = { Y3: 'Странски студенти' };
      await runChecks(
        strategy,
        [createDay({ B3: 'Физика', B5: 'Странски студенти', ...label })],
        1,
      );

      if (!isRecorded) {
        const saved = cache.snapshots.get('spreadsheets') ?? '';
        cache.snapshots.set('spreadsheets', saved.replace(UNPLACED_REGEX, ''));
        await runChecks(
          strategy,
          [createDay({ B3: 'Физика', B5: 'Странски студенти', ...label })],
          1,
        );
      }

      const { text } = await runChecks(
        strategy,
        [createDay({ B3: 'Физика', ...label })],
        STABLE_CHECKS,
      );

      expect(text).toContain(REMOVED_HEADING);
      expect(text).not.toContain('надвор од табелата');
    },
  );

  it('sends a general message when the layout is unknown', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [PHYSICS], 1);
    const { counts, text } = await runChecks(
      strategy,
      [{ cells: { B7: 'Физика' }, name: 'Нов' }],
      STABLE_CHECKS,
    );

    expect(counts.at(-1)).toBe(1);
    expect(text).toContain('Распоредот е ажуриран.');
    expect(text).not.toContain('Отстранети');
  });

  it('records an unchanged spreadsheet silently once it can be read', async () => {
    const { text } = parseExamSpreadsheet(createWorkbook([PHYSICS]));
    const fingerprint = createHash('sha256').update(text).digest('hex');
    cache.snapshots.set(
      'spreadsheets',
      JSON.stringify({ [LINK]: { fingerprint } }),
    );
    const strategy = new ExamsStrategy();
    const readable = await runChecks(strategy, [PHYSICS], STABLE_CHECKS + 1);
    const changed = await runChecks(
      strategy,
      [createDay({ B5: 'Физика' })],
      STABLE_CHECKS,
    );

    expect(new Set(readable.counts)).toStrictEqual(new Set([0]));
    expect(changed.counts.at(-1)).toBe(1);
    expect(changed.text).toContain('Изменети испити');
  });

  it('announces a spreadsheet that can be read after an edit', async () => {
    const strategy = new ExamsStrategy();
    const list = { cells: { A1: LISTED_SUBJECT }, name: LIST_NAME };
    await runChecks(strategy, [list], 1);
    const { counts, text } = await runChecks(
      strategy,
      [PHYSICS, list],
      STABLE_CHECKS + 1,
    );

    expect(counts).toStrictEqual([0, 0, 0, 0, 1, 0]);
    expect(text).toContain('Распоредот е ажуриран.');
  });

  it('keeps a large update within the Discord limit', async () => {
    const strategy = new ExamsStrategy();
    const list = Object.fromEntries(
      Array.from({ length: 300 }, (_, index) => [
        `A${index + 1}`,
        `Предмет ${index}`,
      ]),
    );
    await runChecks(strategy, [PHYSICS], 1);
    const { text } = await runChecks(
      strategy,
      [PHYSICS, { cells: list, name: LIST_NAME }],
      STABLE_CHECKS,
    );

    expect(text).toMatch(HIDDEN_REGEX);
    expect(text.length).toBeLessThan(4_000);
  });

  it('retries an uncommitted change', async () => {
    const strategy = new ExamsStrategy();
    await runChecks(strategy, [PHYSICS], 1);
    await runChecks(strategy, [createDay({ B3: 'Физика 2' })], 4);
    const failed = await check(strategy);
    const retried = await check(strategy);

    expect(failed.posts).toHaveLength(1);
    expect(retried.posts).toHaveLength(1);
  });
});

describe('exam spreadsheet downloads', () => {
  it('ignores schedules that are not SharePoint spreadsheets', async () => {
    const fetchMock = mockSite(createWorkbook([PHYSICS]), {
      link: 'https://finki.edupage.org/timetable/',
    });
    const result = await check(new ExamsStrategy());

    expect(result.itemsFound).toBe(0);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('rejects an oversized download', async () => {
    mockSite(new Uint8Array(10_000_001));

    await expect(check(new ExamsStrategy())).rejects.toMatchObject({
      cause: { message: 'Response is too large' },
    });
  });

  it('keeps watching other spreadsheets when one is broken', async () => {
    const strategy = new ExamsStrategy();
    const brokenLink = 'https://files.sharepoint.com/:x:/g/broken';
    const mockBoth = (sheets: SheetFixture[]) => {
      const workingFetch = mockSite(
        createWorkbook(sheets),
      ).getMockImplementation();

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        if (input === NOTICE_BOARD_URL) {
          return Promise.resolve(
            new Response(createCard(brokenLink) + createCard(LINK)),
          );
        }

        return input instanceof URL && input.href.startsWith(brokenLink)
          ? Promise.resolve(new Response(null, { status: 404 }))
          : (workingFetch?.(input, init) ?? Promise.reject(new Error('fetch')));
      });
    };

    mockBoth([PHYSICS]);

    await expect(check(strategy)).rejects.toThrow('Failed to fetch');

    mockBoth([createDay({ B3: 'Веројатност' })]);

    for (let index = 1; index < STABLE_CHECKS; index += 1) {
      await expect(check(strategy)).rejects.toThrow('Failed to fetch');
    }

    const changed = await check(strategy);
    changed.commit();

    expect(changed.posts).toHaveLength(1);
    await expect(check(strategy)).rejects.toThrow('Failed to fetch');
  });

  it('does not send the access cookie to another site', async () => {
    const fetchMock = mockSite(createWorkbook([PHYSICS]), {
      target: 'https://elsewhere.example/login',
    });

    await expect(check(new ExamsStrategy())).rejects.toMatchObject({
      cause: { status: 302 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
