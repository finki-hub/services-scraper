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
const COOKIE_REGEX = /^[^;]+/u;

const SpreadsheetSchema = z.object({
  exams: z.array(ExamSchema).optional(),
  fingerprint: z.string(),
});
const SnapshotSchema = z.record(z.string(), SpreadsheetSchema);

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

  return new Uint8Array(await response.arrayBuffer());
};

const readSpreadsheet = async (link: string): Promise<Spreadsheet> => {
  const { exams, text } = parseExamSpreadsheet(await downloadSpreadsheet(link));

  return {
    exams,
    fingerprint: createHash('sha256')
      .update(exams === undefined ? text : JSON.stringify(exams))
      .digest('hex'),
  };
};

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

    for (const [title, link] of links) {
      if (!isSpreadsheetLink(link) || next.has(link)) continue;

      const current = await readSpreadsheet(link);
      const known = previous[link];

      if (known === undefined || !this.isStableChange(link, known, current)) {
        next.set(link, known ?? current);
        continue;
      }

      next.set(link, current);
      posts.push({
        component: createExamUpdateComponent(
          title,
          link,
          known.exams === undefined || current.exams === undefined
            ? undefined
            : diffExams(known.exams, current.exams),
        ),
        id: `exams:${link}:${current.fingerprint}`,
      });
    }

    return {
      commit: () => {
        setSnapshot(
          scraperId,
          SNAPSHOT_KEY,
          JSON.stringify(Object.fromEntries(next)),
        );
      },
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
