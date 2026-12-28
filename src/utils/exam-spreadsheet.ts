import * as cheerio from 'cheerio';
import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';

export const ExamSchema = z.object({
  date: z.string(),
  rooms: z.array(z.string()),
  subject: z.string(),
  time: z.string(),
});

export type Exam = z.infer<typeof ExamSchema>;

type Range = { bottom: number; left: number; right: number; top: number };

type Sheet = {
  cells: Map<string, string>;
  merges: Map<string, Range>;
  name: string;
};

const MAX_UNZIPPED_SIZE = 50_000_000;
const MAX_COLUMN = 16_384;
const MAX_ROW = 1_048_576;
const MINUTES_PER_DAY = 1_440;
const DEFAULT_SLOT_MINUTES = 30;
const HEADER_ROW = 2;
const REFERENCE_REGEX = /^(?<column>[A-Z]+)(?<row>\d+)$/u;
const CLOCK_REGEX = /^(?<hours>\d{1,2}):(?<minutes>\d{2})$/u;
const FRACTION_REGEX = /^0?\.\d+$/u;
const DIGIT_REGEX = /\d/u;
const LETTER_REGEX = /\p{Letter}/u;

const clean = (text: string): string => text.replaceAll(/\s+/gu, ' ').trim();

const compareText = (left: string, right: string): number => {
  if (left < right) return -1;

  return left > right ? 1 : 0;
};

const toKey = (row: number, column: number): string => `${row}:${column}`;

const parseReference = (
  reference: string,
): undefined | { column: number; row: number } => {
  const groups = REFERENCE_REGEX.exec(reference)?.groups;

  if (groups === undefined) return undefined;

  const letters = groups['column'] ?? '';
  let column = 0;

  for (const letter of letters) {
    column = column * 26 + (letter.codePointAt(0) ?? 0) - 64;
  }

  const row = Number(groups['row']);

  return column > MAX_COLUMN || row > MAX_ROW ? undefined : { column, row };
};

const parseRange = (reference: string): Range | undefined => {
  const [start = '', end = start] = reference.split(':', 2);
  const from = parseReference(start);
  const to = parseReference(end);

  return from === undefined || to === undefined
    ? undefined
    : { bottom: to.row, left: from.column, right: to.column, top: from.row };
};

// Excel stores times as fractions of a day.
const parseMinutes = (value: string): number | undefined => {
  const clock = CLOCK_REGEX.exec(value)?.groups;

  if (clock !== undefined) {
    return Number(clock['hours']) * 60 + Number(clock['minutes']);
  }

  return FRACTION_REGEX.test(value)
    ? Math.round(Number(value) * MINUTES_PER_DAY)
    : undefined;
};

const formatMinutes = (minutes: number): string =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

const readSheets = (file: Uint8Array): Sheet[] => {
  let totalSize = 0;
  const entries = unzipSync(file, {
    filter: ({ name, originalSize, size }) => {
      const isNeeded =
        name.startsWith('xl/') &&
        (name.endsWith('.xml') || name.endsWith('.rels'));

      // Uncompressed entries are copied using their stored size.
      if (isNeeded) totalSize += Math.max(originalSize, size);

      if (totalSize > MAX_UNZIPPED_SIZE) {
        throw new Error('Excel workbook is too large');
      }

      return isNeeded;
    },
  });
  const loadXml = (path: string) => {
    const entry = entries[path];

    return entry === undefined
      ? undefined
      : cheerio.load(strFromU8(entry), { xml: true });
  };
  const $workbook = loadXml('xl/workbook.xml');
  const $relations = loadXml('xl/_rels/workbook.xml.rels');

  if ($workbook === undefined || $relations === undefined) {
    throw new Error('Not an Excel workbook');
  }

  const $strings = loadXml('xl/sharedStrings.xml');
  const strings =
    $strings === undefined
      ? []
      : [...$strings('si')].map((item) =>
          $strings(item).find('t').not('rPh t').text(),
        );
  const paths = new Map(
    [...$relations('Relationship')].map((relation) => {
      const target = $relations(relation).attr('Target') ?? '';

      return [
        $relations(relation).attr('Id'),
        target.startsWith('/') ? target.slice(1) : `xl/${target}`,
      ] as const;
    }),
  );

  return [...$workbook('sheet')]
    .filter(
      (sheet) => ($workbook(sheet).attr('state') ?? 'visible') === 'visible',
    )
    .map((sheet) => {
      const $sheet = loadXml(paths.get($workbook(sheet).attr('r:id')) ?? '');

      if ($sheet === undefined) {
        throw new Error('Missing Excel worksheet');
      }

      const cells = new Map<string, string>();
      const merges = new Map<string, Range>();

      for (const cell of $sheet('c')) {
        const position = parseReference($sheet(cell).attr('r') ?? '');
        const value = $sheet(cell).children('v').text();
        const type = $sheet(cell).attr('t');
        let text = value;

        if (type === 's') {
          text = value === '' ? '' : (strings[Number(value)] ?? '');
        } else if (type === 'inlineStr') {
          text = $sheet(cell).find('is t').text();
        }

        if (position !== undefined && clean(text) !== '') {
          cells.set(toKey(position.row, position.column), clean(text));
        }
      }

      for (const merge of $sheet('mergeCell')) {
        const range = parseRange($sheet(merge).attr('ref') ?? '');

        if (range !== undefined) {
          merges.set(toKey(range.top, range.left), range);
        }
      }

      return {
        cells,
        merges,
        name: clean($workbook(sheet).attr('name') ?? ''),
      };
    });
};

const parsePosition = (key: string): { column: number; row: number } => {
  const [row = 0, column = 0] = key.split(':').map(Number);

  return { column, row };
};

const getRange = (sheet: Sheet, row: number, column: number): Range =>
  sheet.merges.get(toKey(row, column)) ?? {
    bottom: row,
    left: column,
    right: column,
    top: row,
  };

const getRooms = (sheet: Sheet): Map<number, string> => {
  const rooms = new Map<number, string>();

  for (const [key, text] of sheet.cells) {
    const { column, row } = parsePosition(key);

    if (row !== HEADER_ROW || column === 1) continue;

    const { left, right } = getRange(sheet, row, column);

    for (let current = left; current <= right; current += 1) {
      rooms.set(current, text);
    }
  }

  return rooms;
};

const getTimes = (sheet: Sheet): Map<number, number> => {
  const times = new Map<number, number>();

  for (const [key, text] of sheet.cells) {
    const { column, row } = parsePosition(key);
    const minutes = parseMinutes(text);

    if (minutes !== undefined && column === 1 && row > HEADER_ROW) {
      times.set(row, minutes);
    }
  }

  return times;
};

// A sheet for one day: rooms in the second row, times in the first column.
const parseDaySheet = (
  sheet: Sheet,
  rooms: Map<number, string>,
  times: Map<number, number>,
): Exam[] | undefined => {
  const title = sheet.cells.get(toKey(1, 1)) ?? '';
  const date = LETTER_REGEX.test(title) ? title : sheet.name;
  const lastRow = Math.max(...times.keys());
  const exams = new Map<string, Exam>();

  for (const [key, subject] of sheet.cells) {
    const { column, row } = parsePosition(key);

    // Skips the headers, text around the table and "." placeholders.
    if (
      row <= HEADER_ROW ||
      row > lastRow ||
      !rooms.has(column) ||
      !LETTER_REGEX.test(subject)
    ) {
      continue;
    }

    const { bottom, left, right } = getRange(sheet, row, column);
    const start = times.get(row);
    const last = times.get(bottom);

    if (start === undefined || last === undefined) return undefined;

    const beforeLast = times.get(bottom - 1) ?? last - DEFAULT_SLOT_MINUTES;
    const end = times.get(bottom + 1) ?? last + (last - beforeLast);
    const time = `${formatMinutes(start)} - ${formatMinutes(end)}`;
    const id = JSON.stringify([subject, time]);
    const exam = exams.getOrInsert(id, { date, rooms: [], subject, time });

    for (let current = left; current <= right; current += 1) {
      const room = rooms.get(current);

      if (room !== undefined && !exam.rooms.includes(room)) {
        exam.rooms.push(room);
      }
    }
  }

  return exams.values().toArray();
};

// Text next to or below the table of a day, such as the legend, stray notes or
// exams without a room.
const getUnplaced = (
  sheet: Sheet,
  rooms: Map<number, string>,
  times: Map<number, number>,
): string[] => {
  const lastRow = Math.max(...times.keys());

  return sheet.cells
    .entries()
    .filter(([key, text]) => {
      const { column, row } = parsePosition(key);

      return (
        row > HEADER_ROW &&
        (row > lastRow || !rooms.has(column)) &&
        LETTER_REGEX.test(text)
      );
    })
    .map(([, text]) => text)
    .toArray();
};

// A plain list of subjects, such as exams held by arrangement.
const parseListSheet = (sheet: Sheet): Exam[] | undefined => {
  const subjects = new Set<string>();

  for (const [key, text] of sheet.cells) {
    if (!LETTER_REGEX.test(text)) {
      continue;
    }

    const { column, row } = parsePosition(key);

    // A note next to a subject, such as "нема колоквиум". Digits may be a date,
    // time or room, which must not be ignored.
    if (
      column === 2 &&
      !DIGIT_REGEX.test(text) &&
      LETTER_REGEX.test(sheet.cells.get(toKey(row, 1)) ?? '')
    ) {
      continue;
    }

    if (column !== 1) return undefined;

    subjects.add(text);
  }

  return [...subjects].map((subject) => ({
    date: sheet.name,
    rooms: [],
    subject,
    time: '',
  }));
};

export type ExamSpreadsheet = {
  // Undefined when any sheet has an unknown layout, since the exams missing
  // from it would look like they were removed.
  exams: Exam[] | undefined;
  // All text and merged ranges, which still show that an unknown layout has changed.
  text: string;
  // Text around the tables, where exams are kept until they get a room.
  unplaced: string[];
};

export const parseExamSpreadsheet = (file: Uint8Array): ExamSpreadsheet => {
  const sheets = readSheets(file);
  const unplaced: string[] = [];
  const parsed = sheets.map((sheet) => {
    const rooms = getRooms(sheet);
    const times = getTimes(sheet);

    if (rooms.size === 0 || times.size === 0) return parseListSheet(sheet);

    unplaced.push(...getUnplaced(sheet, rooms, times));

    return parseDaySheet(sheet, rooms, times);
  });
  const known = parsed.filter((sheetExams) => sheetExams !== undefined);
  // Sorted and without duplicates, so that only real changes make a difference.
  const byKey = new Map(
    known
      .flat()
      .map((exam) => ({ ...exam, rooms: exam.rooms.toSorted(compareText) }))
      .map((exam) => [JSON.stringify(exam), exam] as const)
      .toSorted(([left], [right]) => compareText(left, right)),
  );
  const exams = byKey.values().toArray();

  return {
    exams:
      known.length === parsed.length && exams.some(({ time }) => time !== '')
        ? exams
        : undefined,
    text: JSON.stringify(
      sheets.map(({ cells, merges, name }) => [
        name,
        cells.entries().toArray(),
        merges.values().toArray(),
      ]),
    ),
    unplaced,
  };
};
