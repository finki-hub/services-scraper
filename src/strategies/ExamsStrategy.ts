import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { PostData } from '../lib/Post.js';
import type {
  ScraperStrategy,
  StrategyContext,
  StrategyResult,
} from '../lib/Scraper.js';

import { getSnapshot, setSnapshot } from '../utils/cache.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { ExamSchema, parseExamSpreadsheet } from '../utils/exam-spreadsheet.js';
import { createExamUpdateComponent, diffExams } from '../utils/exams.js';
import { fetchWithTimeout, readBody } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';
import { fetchScheduleLinks } from '../utils/notice-board.js';
import { StableChanges } from '../utils/stable-changes.js';

const SNAPSHOT_KEY = 'spreadsheets';
const MAX_DOWNLOAD_SIZE = 10_000_000;
const COOKIE_REGEX = /^[^;]+/u;

const SpreadsheetSchema = z.object({
  exams: z.array(ExamSchema).optional(),
  fingerprint: z.string(),
  unplaced: z.array(z.string()).optional(),
});
const SnapshotSchema = z.record(z.string(), SpreadsheetSchema);

type CurrentSpreadsheet = Spreadsheet & {
  textFingerprint: string;
  unplaced: string[];
};
type Spreadsheet = z.infer<typeof SpreadsheetSchema>;

const isSpreadsheetLink = (link: string): boolean => {
  const url = new URL(link);

  return (
    url.protocol === 'https:' &&
    url.hostname.endsWith('.sharepoint.com') &&
    url.pathname.startsWith('/:x:/')
  );
};

const assertStatus = (response: Response, isExpected: boolean): void => {
  if (!isExpected) {
    throw new HttpError(
      response.status,
      `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
    );
  }
};

// A share link grants access through a cookie set on its redirect, which fetch
// does not carry over by itself.
const downloadSpreadsheet = async (link: string): Promise<Uint8Array> => {
  const url = new URL(link);
  url.searchParams.set('download', '1');

  const redirect = await fetchWithTimeout(url, { redirect: 'manual' });
  const target = URL.parse(redirect.headers.get('location') ?? '', url);
  await redirect.body?.cancel();
  assertStatus(
    redirect,
    redirect.status === 302 &&
      redirect.headers.has('location') &&
      target?.origin === url.origin,
  );

  const cookie = redirect.headers
    .getSetCookie()
    .map((value) => COOKIE_REGEX.exec(value)?.[0] ?? '')
    .join('; ');
  const response = await fetchWithTimeout(target ?? url, {
    headers: { cookie },
    redirect: 'manual',
  });
  assertStatus(response, response.ok);

  return readBody(response, MAX_DOWNLOAD_SIZE);
};

const createFingerprint = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

const readSpreadsheet = async (link: string): Promise<CurrentSpreadsheet> => {
  const { exams, text, unplaced } = parseExamSpreadsheet(
    await downloadSpreadsheet(link),
  );

  return {
    exams,
    fingerprint: createFingerprint(
      exams === undefined ? text : JSON.stringify(exams),
    ),
    textFingerprint: createFingerprint(text),
    unplaced,
  };
};

// A spreadsheet saved without exams has the fingerprint of its text, so a match
// means that only the parser has changed since then.
const isNewlyReadable = (
  known: Spreadsheet,
  { textFingerprint }: CurrentSpreadsheet,
): boolean => known.fingerprint === textFingerprint;

// Spreadsheets saved before this text was recorded get it while unchanged.
const addUnplaced = (
  known: Spreadsheet,
  { fingerprint, unplaced }: CurrentSpreadsheet,
): Spreadsheet =>
  known.unplaced === undefined && known.fingerprint === fingerprint
    ? { ...known, unplaced }
    : known;

// Text that was already next to the table is a label, not a moved exam.
const getNewlyUnplaced = (
  known: Spreadsheet,
  { unplaced }: CurrentSpreadsheet,
): string[] => unplaced.filter((text) => !known.unplaced?.includes(text));

const createPost = (
  title: string,
  link: string,
  known: Spreadsheet,
  current: CurrentSpreadsheet,
): PostData => ({
  component: createExamUpdateComponent(
    title,
    link,
    known.exams === undefined || current.exams === undefined
      ? undefined
      : diffExams(known.exams, current.exams, getNewlyUnplaced(known, current)),
  ),
  id: `exams:${link}:${current.fingerprint}`,
});

/**
 * Announces changes inside the exam spreadsheets linked from the notice board.
 * New spreadsheets are recorded silently, as TimetablesStrategy announces them.
 */
export class ExamsStrategy implements ScraperStrategy {
  private readonly changes = new StableChanges();

  public async getChanges({
    scraperId,
  }: StrategyContext): Promise<StrategyResult> {
    const saved = getSnapshot(scraperId, SNAPSHOT_KEY);
    const previous =
      saved === undefined ? {} : SnapshotSchema.parse(JSON.parse(saved));
    const next = new Map<string, Spreadsheet>();
    const posts: PostData[] = [];
    const links = await fetchScheduleLinks();
    const failures: unknown[] = [];

    for (const { link, title } of links) {
      if (!isSpreadsheetLink(link) || next.has(link)) continue;

      const known = previous[link];
      let current: CurrentSpreadsheet;

      try {
        current = await readSpreadsheet(link);
      } catch (error) {
        failures.push(error);
        if (known !== undefined) next.set(link, known);
        continue;
      }

      if (known === undefined || isNewlyReadable(known, current)) {
        this.changes.forget(link);
        next.set(link, current);
        continue;
      }

      if (!this.isStableChange(link, known, current)) {
        next.set(link, addUnplaced(known, current));
        continue;
      }

      next.set(link, current);
      posts.push(createPost(title, link, known, current));
    }

    const commit = () => {
      setSnapshot(
        scraperId,
        SNAPSHOT_KEY,
        JSON.stringify(Object.fromEntries(next)),
      );
    };

    // One broken spreadsheet must not hold back the others: their changes are
    // sent first, and the next check reports the failure.
    if (failures.length > 0 && posts.length === 0) {
      commit();

      throw new Error(ERROR_MESSAGES.fetchFailed, { cause: failures[0] });
    }

    return {
      commit,
      itemsFound: next.size,
      posts,
    };
  }

  private isStableChange(
    link: string,
    known: Spreadsheet,
    { fingerprint }: Spreadsheet,
  ): boolean {
    if (fingerprint === known.fingerprint) {
      this.changes.forget(link);

      return false;
    }

    return this.changes.isStable(link, fingerprint);
  }
}
