import * as cheerio from 'cheerio';

import type { WordPressItem } from './base/WordPressResponse.js';

import { toLocalDate } from '../utils/calendar.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { formatDeadline } from '../utils/deadlines.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';
import { logger } from '../utils/logger.js';
import { errorCategory } from '../utils/safe-error.js';
import {
  type PostDetail,
  WordPressStrategy,
} from './base/WordPressStrategy.js';

const JOBS_URL =
  'https://finki.ukim.mk/za-nas/studenti-i-zaednica/jobs-and-internships/';
const DEADLINE_REGEX = /Рок:\s*(?<date>\d{2}\.\d{2}\.\d{4})/u;
// The page that lists the jobs can be older than the newest job.
const RECENT_SECONDS = 24 * 60 * 60;

const fetchPage = async (url: string): Promise<cheerio.CheerioAPI> => {
  const response = await fetchWithTimeout(url);

  if (!response.ok) {
    throw new HttpError(
      response.status,
      `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
    );
  }

  return cheerio.load(await response.text());
};

const findListed = (
  $: cheerio.CheerioAPI,
  items: readonly WordPressItem[],
): Map<number, string> =>
  new Map(
    $('.job-card')
      .toArray()
      .flatMap((element) => {
        const $card = $(element);
        const href = $card.find('.job-card__title a').attr('href') ?? '';
        const url = URL.parse(href, JOBS_URL)?.href;
        const item = items.find(({ link }) => link === url);

        return item === undefined
          ? []
          : [[item.id, $card.find('.job-card__meta').text()] as const];
      }),
  );

const createDetail = (
  text: string,
  item: WordPressItem,
): PostDetail | undefined => {
  const date = DEADLINE_REGEX.exec(text)?.groups?.['date'];

  if (date === undefined) return undefined;

  const line = formatDeadline(
    [`Краен рок: ${date}`],
    toLocalDate(item.date_gmt * 1_000),
  );

  if (line === undefined) return undefined;

  return {
    facts: date,
    isDeadline: true,
    isOver: date.split('.').toReversed().join('-') < toLocalDate(Date.now()),
    line,
  };
};

export class JobsStrategy extends WordPressStrategy {
  public collection = 'jobs-and-internships';

  public override factsLabel = 'Изменет рок';

  public override maxTextLength = 1_000;

  public override reportsEdits = true;

  // The deadline of a job is only on the site's pages.
  protected override async fetchDetails(
    items: readonly WordPressItem[],
  ): Promise<ReadonlyMap<number, PostDetail>> {
    const texts = new Map<number, string>();

    try {
      let isDone = false;
      let page = 1;

      // Each page lists some of the jobs, from the newest one.
      while (!isDone) {
        const $ = await fetchPage(`${JOBS_URL}?pg=${page}`);
        const found = findListed($, items);

        const isRepeated = found.keys().every((id) => texts.has(id));

        for (const [id, text] of found) texts.set(id, text);

        isDone = isRepeated || texts.size >= items.length;
        page += 1;
      }

      const recent = Date.now() / 1_000 - RECENT_SECONDS;

      const unlisted = items.filter(
        ({ date_gmt: published, id }) => published > recent && !texts.has(id),
      );

      for (const item of unlisted) {
        const $job = await fetchPage(item.link);
        texts.set(item.id, $job('.job-single__meta').text());
      }
    } catch (error) {
      // A job is still worth announcing without them.
      logger.warn(`Failed to fetch the job deadlines: ${errorCategory(error)}`);
    }

    return new Map(
      items.flatMap((item) => {
        const detail = createDetail(texts.get(item.id) ?? '', item);

        return detail === undefined ? [] : [[item.id, detail] as const];
      }),
    );
  }
}
