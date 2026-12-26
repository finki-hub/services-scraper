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
import { formatCountdown, toLocalDate } from '../utils/calendar.js';
import { encodeLink, truncateString } from '../utils/components.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';
import { createThesisContainer } from '../utils/thesis.js';

const NOTICES_SELECTOR =
  '[data-tab-slug="javni-odbrani-na-doktorski-disertacii"]';

const HEADING_REGEX = /^С О О П Ш Т Е Н И Е\s*/u;
const SLOT_DATE_REGEX = /^На (?:ден )?(?<date>\d{1,2}\. ?\d{1,2}\. ?\d{4})/u;
const DATE_REGEX = /(?<day>\d{1,2})\. ?(?<month>\d{1,2})\. ?(?<year>\d{4})/gu;
const PLACE_REGEX =
  /(?<time>\d{1,2}[.:]\d{2}) ?(?:часот|ч\.?),? (?:во|на) (?<place>.+?),? кандидат/u;
const CANDIDATE_REGEX = /кандидат(?:от|ката)? (?<candidate>.+?) ќе /u;
const TITLE_REGEX = /наслов:? ?[„“"] ?(?<title>.+?) ?[“”"],? под менторство/u;
const MENTOR_REGEX = /под менторство на (?<mentor>.+?)\.?(?: Скопје, ?\d.*)?$/u;

type Notice = {
  candidate: string | undefined;
  // ISO date, which compares as text.
  date: string | undefined;
  // Every date in the text, however the notice is worded.
  dates: string[];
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

const parseDates = (text = ''): string[] =>
  text
    .matchAll(DATE_REGEX)
    .map(({ groups }) =>
      [
        groups?.['year'],
        groups?.['month']?.padStart(2, '0'),
        groups?.['day']?.padStart(2, '0'),
      ].join('-'),
    )
    .toArray();

const getPdfUrl = (
  $notice: Cheerio<Element>,
  link: string,
): string | undefined => {
  const href = $notice.find('a[href*=".pdf" i]').first().attr('href') ?? '';
  const url = URL.parse(href, link);

  if (href === '' || url === null) return undefined;

  return ['http:', 'https:'].includes(url.protocol)
    ? encodeLink(url.href)
    : undefined;
};

const parseNotice = ($notice: Cheerio<Element>, link: string): Notice => {
  // Paragraphs and lines would otherwise run together.
  $notice.find('br, div, p').after(' ');

  const text = normalize($notice.text()).replace(HEADING_REGEX, '');
  const [date] = parseDates(SLOT_DATE_REGEX.exec(text)?.groups?.['date']);
  const { place, time: rawTime } = PLACE_REGEX.exec(text)?.groups ?? {};
  const time = rawTime?.replace('.', ':').padStart(5, '0');

  return {
    candidate: CANDIDATE_REGEX.exec(text)?.groups?.['candidate'],
    date,
    dates: parseDates(text),
    // A corrected name or title is not a new defence, but a new time or place
    // has to be announced.
    id:
      date === undefined || time === undefined || place === undefined
        ? text
        : [date, time, place.toLowerCase()].join(' '),
    mentor: MENTOR_REGEX.exec(text)?.groups?.['mentor'],
    place,
    text,
    time,
    title: TITLE_REGEX.exec(text)?.groups?.['title'],
    url: getPdfUrl($notice, link),
  };
};

const createPost = (
  { candidate, date, id, mentor, place, text, time, title, url }: Notice,
  link: string,
  accentColor: number | undefined,
): PostData => {
  const shared = {
    accentColor,
    typeLabel: 'Докторска дисертација',
  };

  // The notices are written by hand, so one that is worded differently is
  // posted as it is.
  if (
    candidate === undefined ||
    date === undefined ||
    mentor === undefined ||
    place === undefined ||
    time === undefined ||
    title === undefined
  ) {
    return {
      component: createThesisContainer({
        ...shared,
        content: text,
        identity: 'Јавна одбрана',
        people: [],
        title: 'Соопштение',
        // The page has the full text when it is too long for a post.
        url: link,
      }),
      id,
    };
  }

  const day = date.split('-').toReversed().join('.');
  const countdown = formatCountdown(date, time);
  const slot = countdown === undefined ? time : `${time} (${countdown})`;

  return {
    component: createThesisContainer({
      ...shared,
      content: `Одбрана: ${day}, ${slot}, ${place}`,
      identity: truncateString(candidate, 100),
      people: [{ label: 'Ментор', name: truncateString(mentor, 200) }],
      title: truncateString(title),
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
    const isPast = ({ dates }: Notice) =>
      dates.length > 0 && dates.every((date) => date < today);
    // The newest notices are first on the page and are posted last.
    const uniqueNotices = new Map(
      notices.toReversed().map((notice) => [notice.id, notice]),
    );
    const posted = uniqueNotices
      .values()
      .filter((notice) => !isPast(notice) && !seenIds.has(notice.id))
      .take(maxPosts)
      .toArray();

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
