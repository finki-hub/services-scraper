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
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';
import { fetchScheduleLinks } from '../utils/notice-board.js';

const SNAPSHOT_KEY = 'spreadsheets';
// Consecutive checks a change must survive, so that an edit in progress is not
// announced piece by piece.
const STABLE_CHECKS = 5;
const MAX_DOWNLOAD_SIZE = 10_000_000;
const COOKIE_REGEX = /^[^;]+/u;

const SpreadsheetSchema = z.object({
  exams: z.array(ExamSchema).optional(),
  fingerprint: z.string(),
});
const SnapshotSchema = z.record(z.string(), SpreadsheetSchema);

type CurrentSpreadsheet = Spreadsheet & { unplaced: string[] };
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

const readBody = async (response: Response): Promise<Uint8Array> => {
  const chunks: Uint8Array[] = [];
  let size = 0;

  const body = response.body ?? [];

  for await (const chunk of body) {
    size += chunk.byteLength;

    // Leaving the loop also cancels the download.
    if (size > MAX_DOWNLOAD_SIZE) {
      throw new Error('Excel workbook is too large');
    }

    chunks.push(chunk);
  }

  return new Uint8Array(Buffer.concat(chunks));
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

  return readBody(response);
};

const readSpreadsheet = async (link: string): Promise<CurrentSpreadsheet> => {
  const { exams, text, unplaced } = parseExamSpreadsheet(
    await downloadSpreadsheet(link),
  );

  return {
    exams,
    fingerprint: createHash('sha256')
      .update(exams === undefined ? text : JSON.stringify(exams))
      .digest('hex'),
    unplaced,
  };
};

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
      : diffExams(known.exams, current.exams, current.unplaced),
  ),
  id: `exams:${link}:${current.fingerprint}`,
});

/**
 * Announces changes inside the exam spreadsheets linked from the notice board.
 * New spreadsheets are recorded silently, as TimetablesStrategy announces them.
 */
export class ExamsStrategy implements ScraperStrategy {
  private readonly pending = new Map<
    string,
    { checks: number; fingerprint: string }
  >();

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

      if (known === undefined) {
        this.pending.delete(link);
        next.set(link, current);
        continue;
      }

      if (!this.isStableChange(link, known, current)) {
        next.set(link, known);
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
      this.pending.delete(link);

      return false;
    }

    const pending = this.pending.get(link);
    const checks =
      pending?.fingerprint === fingerprint ? pending.checks + 1 : 1;
    this.pending.set(link, { checks, fingerprint });

    return checks >= STABLE_CHECKS;
  }
}
