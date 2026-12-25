import { strToU8, zipSync } from 'fflate';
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
const STABLE_CHECKS = 5;
const HIDDEN_REGEX = /\+ уште \d+ промени/u;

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

    if (url === 'https://finki.ukim.mk/announcements/') {
      return Promise.resolve(
        new Response(
          `<a class="schedule-card" href="${link}"><span class="schedule-card__heading">${TITLE}</span></a>`,
        ),
      );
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
        { cells: { A1: 'Визуелизација', C9: ',' }, name: 'По договор' },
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
          date: 'По договор',
          rooms: [],
          subject: 'Визуелизација',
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
    expect(text).toContain('Отстранети испити');
    expect(text).toContain('Физика');
  });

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
      [PHYSICS, { cells: list, name: 'По договор' }],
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

  it('does not send the access cookie to another site', async () => {
    const fetchMock = mockSite(createWorkbook([PHYSICS]), {
      target: 'https://elsewhere.example/login',
    });

    await expect(check(new ExamsStrategy())).rejects.toThrow('302');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
