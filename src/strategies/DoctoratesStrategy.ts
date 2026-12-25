import type { Cheerio } from 'cheerio';

import * as cheerio from 'cheerio';

import type { CheerioElement as Element } from '../lib/Html.js';
import type { PostData } from '../lib/Post.js';
import type {
  ScraperStrategy,
  StrategyContext,
  StrategyResult,
} from '../lib/Scraper.js';

import { getSeenPostIds, markPostsSeen } from '../utils/cache.js';
import { toLocalDate } from '../utils/calendar.js';
import { truncateString } from '../utils/components.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';
import { createThesisContainer } from '../utils/thesis.js';

const NOTICES_SELECTOR =
  '[data-tab-slug="javni-odbrani-na-doktorski-disertacii"]';

const HEADING_REGEX = /^С О О П Ш Т Е Н И Е\s*/u;
const DATE_REGEX = /^На (?<day>\d{1,2})\.(?<month>\d{1,2})\.(?<year>\d{4})/u;
const PLACE_REGEX =
  /(?<time>\d{1,2}[.:]\d{2}) ?(?:часот|ч\.?),? (?:во|на) (?<place>.+?),? кандидат/u;
const CANDIDATE_REGEX = /кандидат(?:от|ката)? (?<candidate>.+?) ќе /u;
const TITLE_REGEX = /наслов:? ?[„“"] ?(?<title>.+?) ?[“”"],? под менторство/u;
const MENTOR_REGEX = /под менторство на (?<mentor>.+?)\.?(?: Скопје, ?\d.*)?$/u;

type Notice = {
  candidate: string | undefined;
  // ISO date, which compares as text.
  date: string | undefined;
  id: string;
  mentor: string | undefined;
  place: string | undefined;
  text: string;
  time: string | undefined;
  title: string | undefined;
  url: string | undefined;
};

const normalize = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

const parseDate = (text: string): string | undefined => {
  const groups = DATE_REGEX.exec(text)?.groups;

  return groups === undefined
    ? undefined
    : [
        groups['year'],
        groups['month']?.padStart(2, '0'),
        groups['day']?.padStart(2, '0'),
      ].join('-');
};

const getUrl = (
  $notice: Cheerio<Element>,
  link: string,
): string | undefined => {
  const href = $notice.find('a[href]').first().attr('href');

  if (href === undefined || !URL.canParse(href, link)) return undefined;

  const { href: url, protocol } = new URL(href, link);

  return ['http:', 'https:'].includes(protocol) ? url : undefined;
};

const parseNotice = ($notice: Cheerio<Element>, link: string): Notice => {
  const text = normalize($notice.text()).replace(HEADING_REGEX, '');
  const date = parseDate(text);
  const { place, time } = PLACE_REGEX.exec(text)?.groups ?? {};

  return {
    candidate: CANDIDATE_REGEX.exec(text)?.groups?.['candidate'],
    date,
    // A corrected name or title is not a new defence, but a new time or place
    // has to be announced.
    id:
      date === undefined || time === undefined || place === undefined
        ? text
        : [date, time.replace('.', ':'), place.toLowerCase()].join(' '),
    mentor: MENTOR_REGEX.exec(text)?.groups?.['mentor'],
    place,
    text,
    time: time?.replace('.', ':'),
    title: TITLE_REGEX.exec(text)?.groups?.['title'],
    url: getUrl($notice, link),
  };
};

const createPost = (
  { candidate, date, id, mentor, place, text, time, title, url }: Notice,
  link: string,
  accentColor: number | undefined,
): PostData => {
  // The notices are written by hand, so one that is worded differently is
  // posted as it is.
  const isParsed = [candidate, date, mentor, place, time, title].every(
    (value) => value !== undefined,
  );
  const day = date?.split('-').toReversed().join('.');

  return {
    component: createThesisContainer({
      accentColor,
      content: isParsed ? `Одбрана: ${day}, ${time}, ${place}` : text,
      identity: truncateString(candidate ?? 'Јавна одбрана', 100),
      people: isParsed
        ? [{ label: 'Ментор', name: truncateString(mentor ?? '?', 200) }]
        : [],
      title: truncateString(title ?? 'Соопштение'),
      typeLabel: 'Докторска дисертација',
      url: url ?? link,
    }),
    id,
  };
};

/**
 * Announces the public defences of doctoral dissertations.
 */
export class DoctoratesStrategy implements ScraperStrategy {
  public async getChanges({
    accentColor,
    link,
    maxPosts,
    scraperId,
  }: StrategyContext): Promise<StrategyResult> {
    const response = await fetchWithTimeout(link);

    if (!response.ok) {
      throw new HttpError(
        response.status,
        `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
      );
    }

    const $ = cheerio.load(await response.text());
    const $panel = $(NOTICES_SELECTOR);
    const notices = $panel
      .find('table')
      .map((_, element) => parseNotice($(element), link))
      .filter((_, { text }) => text !== '')
      .toArray();

    // The list may be empty, but other text means that the layout has changed.
    if (
      $panel.length === 0 ||
      (notices.length === 0 && normalize($panel.text()) !== '')
    ) {
      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    const today = toLocalDate(Date.now());
    const seenIds = getSeenPostIds(scraperId);
    const isPast = ({ date }: Notice) => date !== undefined && date < today;
    // The newest notices are first on the page and are posted last.
    const posted = notices
      .filter((notice) => !isPast(notice) && !seenIds.has(notice.id))
      .toReversed()
      .slice(0, maxPosts);

    return {
      commit: () => {
        markPostsSeen(
          scraperId,
          posted.map(({ id }) => id),
        );
      },
      itemsFound: notices.length,
      posts: posted.map((notice) => createPost(notice, link, accentColor)),
    };
  }
}
