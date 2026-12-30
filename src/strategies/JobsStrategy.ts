import * as cheerio from 'cheerio';

import type { WordPressItem } from './base/WordPressResponse.js';

import { toLocalDate } from '../utils/calendar.js';
import { escapeDiscordText, truncateString } from '../utils/components.js';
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
const MAX_COMPANY_LENGTH = 100;

type JobInfo = { company: string; meta: string };

const normalize = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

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
): Map<number, JobInfo> =>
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
          : [
              [
                item.id,
                {
                  company: normalize($card.find('.job-card__company').text()),
                  meta: $card.find('.job-card__meta').text(),
                },
              ] as const,
            ];
      }),
  );

const createDetail = (
  { company, meta }: JobInfo,
  item: WordPressItem,
): PostDetail | undefined => {
  const title = normalize(cheerio.load(item.title.rendered).text());
  const companyLine =
    company === '' || title.toLowerCase().includes(company.toLowerCase())
      ? undefined
      : `🏢 ${escapeDiscordText(truncateString(company, MAX_COMPANY_LENGTH))}`;
  const date = DEADLINE_REGEX.exec(meta)?.groups?.['date'];
  const deadline =
    date &&
    formatDeadline([`Краен рок: ${date}`], toLocalDate(item.date_gmt * 1_000));

  if (!date || !deadline) {
    return companyLine === undefined
      ? undefined
      : { isOver: false, line: companyLine };
  }

  return {
    facts: date,
    isDeadline: true,
    isOver: date.split('.').toReversed().join('-') < toLocalDate(Date.now()),
    line: [companyLine, deadline]
      .filter((line) => line !== undefined)
      .join('\n'),
  };
};

export class JobsStrategy extends WordPressStrategy {
  public collection = 'jobs-and-internships';

  public override factsLabel = 'Изменет рок';

  public override maxTextLength = 1_000;

  public override reportsEdits = true;

  // The company and deadline of a job are only on the site's pages.
  protected override async fetchDetails(
    items: readonly WordPressItem[],
  ): Promise<ReadonlyMap<number, PostDetail>> {
    const jobs = new Map<number, JobInfo>();

    try {
      let isDone = false;
      let page = 1;

      // Each page lists some of the jobs, from the newest one.
      while (!isDone) {
        const $ = await fetchPage(`${JOBS_URL}?pg=${page}`);
        const found = findListed($, items);

        const isRepeated = found.keys().every((id) => jobs.has(id));

        for (const [id, job] of found) jobs.set(id, job);

        isDone = isRepeated || jobs.size >= items.length;
        page += 1;
      }

      const recent = Date.now() / 1_000 - RECENT_SECONDS;

      const unlisted = items.filter(
        ({ date_gmt: published, id }) => published > recent && !jobs.has(id),
      );

      for (const item of unlisted) {
        const $job = await fetchPage(item.link);
        jobs.set(item.id, {
          company: normalize($job('.job-single__company-name').first().text()),
          meta: $job('.job-single__meta').text(),
        });
      }
    } catch (error) {
      // A job is still worth announcing without them.
      logger.warn(`Failed to fetch the job details: ${errorCategory(error)}`);
    }

    return new Map(
      items.flatMap((item) => {
        const job = jobs.get(item.id);
        const detail = job && createDetail(job, item);

        return detail === undefined ? [] : [[item.id, detail] as const];
      }),
    );
  }
}
