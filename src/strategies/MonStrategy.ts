import * as cheerio from 'cheerio';
import { ContainerBuilder, heading, HeadingLevel, hyperlink } from 'discord.js';

import type { PostData } from '../lib/Post.js';
import type {
  ScraperStrategy,
  StrategyContext,
  StrategyResult,
} from '../lib/Scraper.js';

import {
  getSeenPostIds,
  getSnapshot,
  markPostsSeen,
  setSnapshot,
} from '../utils/cache.js';
import {
  encodeLink,
  escapeDiscordText,
  escapeLinkText,
  truncateString,
} from '../utils/components.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { formatDeadline } from '../utils/deadlines.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { parseUrl, readPlainContent } from '../utils/html-content.js';
import { HttpError } from '../utils/http-error.js';

const BASELINE_SNAPSHOT_KEY = 'calls-baseline';
const CALL_LISTS = [
  'konkursi-i-stipendii/konkursi-mon',
  'konkursi-i-stipendii/stipendii-mon',
];
// Reminders, and shorter periods for applying that are not among the calls.
const NOTICE_LIST = 'odnosi-so-javnost/soopstenija';
// Each page has 9 items, and the ministry can publish more than that in a day.
const MAX_PAGES = 5;
const MAX_TITLE_LENGTH = 300;
const DATE_REGEX = /(?<day>\d{2})\/(?<month>\d{2})\/(?<year>\d{4})/u;
// Dorms, meals and state scholarships. The rest is mostly for schools,
// researchers and studying abroad.
const TOPIC_REGEXES = [
  /студентски(?:те)? дом/iu,
  /(?:студентски|субвенциониран)(?:от|иот)? оброк/iu,
  /стипенди\p{Letter}* на редовни(?:те)? студенти|студентск\p{Letter}* стипенди/iu,
  /стипенди\p{Letter}* за (?:академски )?студи\p{Letter}* од (?:втор|трет) циклус во земјата/iu,
];
// Other notices are results, statements and news about the same topics.
const NOTICE_REGEX =
  /^(?:во тек е (?:аплиц|пријав)|до \d|дополнител|конкурс|нов повик|од (?:\d|утре)|повторен|пријавување|продолжен|продолжување|рокот|јавен повик)/iu;
const EXCLUDED_REGEX =
  /исправка|бодовн|во странство|примени студенти|прифатени|ранг.?лист|резултати|странски(?:те)? (?:државјани|студенти)/iu;
// The calls mention many dates, and only these are for applying.
const PORTAL_REGEX =
  /e-uslugi\.mon\.gov\.mk\/? (?:од [\d.]+ )?до (?=\d{1,2}\.\d{1,2}\.\d{4})/gu;
// Other things can also have a date on the portal.
const APPLICATION_REGEX = /аплиц|документациј|пријав(?:а|ув)/iu;
const OBJECTION_REGEX = /жалб|приговор/iu;
const PERIOD_REGEX = /^рокот за пријавување/iu;
const SENTENCE_REGEX = /(?<=\.)\s+(?=\p{Uppercase_Letter})/u;

const collator = new Intl.Collator('en');

type Call = { date: string; ids: string[]; title: string; url: string };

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

const parseCalls = ($: cheerio.CheerioAPI, link: string): Call[] =>
  $('a[href]:has(> h3)')
    .toArray()
    .flatMap((element) => {
      const $link = $(element);
      const title = $link.text().replaceAll(/\s+/gu, ' ').trim();
      // The date is next to the title, above it.
      const groups = DATE_REGEX.exec($link.parent().siblings().text())?.groups;

      const url = parseUrl($link.attr('href') ?? '', link)?.href;

      if (title === '' || groups === undefined || url === undefined) return [];

      const date = `${groups['year']}-${groups['month']}-${groups['day']}`;

      // Titles without a year are used again for later calls.
      const call: Call = {
        date,
        ids: [url, `title:${date}:${title.toLowerCase()}`],
        title,
        url,
      };

      return [call];
    });

const isSeen = ({ ids }: Call, seenIds: Set<string>): boolean =>
  ids.some((id) => seenIds.has(id));

// Reads the newest calls, up to the page with one that is already known.
const fetchCalls = async (
  list: string,
  link: string,
  seenIds: Set<string>,
): Promise<Call[]> => {
  const calls: Call[] = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const $ = await fetchPage(`${link}/${list}?page=${page}`);
    const pageCalls = parseCalls($, link);

    if (pageCalls.length === 0) {
      // Past the last page.
      if (page > 1) break;

      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    calls.push(...pageCalls);

    if (pageCalls.some((call) => isSeen(call, seenIds))) break;
  }

  return calls;
};

const getTopic = ({ title }: Call): number =>
  EXCLUDED_REGEX.test(title)
    ? -1
    : TOPIC_REGEXES.findIndex((regex) => regex.test(title));

// A call can have a notice on the same day, which says the same.
const findForStudents = (calls: Call[], notices: Call[]): Call[] => {
  const forStudents = calls.filter((call) => getTopic(call) !== -1);
  const days = new Set(
    forStudents.map((call) => `${call.date}:${getTopic(call)}`),
  );

  return [
    ...forStudents,
    ...notices.filter(
      (notice) =>
        NOTICE_REGEX.test(notice.title) &&
        getTopic(notice) !== -1 &&
        !days.has(`${notice.date}:${getTopic(notice)}`),
    ),
  ];
};

// Shows the deadline, or how the call explains it when there are several.
const formatPeriod = (lines: string[], date: string): string | undefined => {
  const sentences = lines
    .flatMap((line) => line.split(SENTENCE_REGEX))
    .filter((sentence) => !OBJECTION_REGEX.test(sentence));
  const ends = sentences
    .filter((sentence) => APPLICATION_REGEX.test(sentence))
    .flatMap((sentence) =>
      sentence
        .matchAll(PORTAL_REGEX)
        // With the time, which can follow the date.
        .map(
          ({ 0: { length }, index }) =>
            `Краен рок: ${sentence.slice(index + length)}`,
        )
        .toArray(),
    );
  const periods = sentences.filter((sentence) => PERIOD_REGEX.test(sentence));

  if (ends.length === 0 && periods.length === 0) {
    return formatDeadline(sentences, date);
  }

  const deadline = formatDeadline([...ends, ...periods], date);

  return deadline === undefined && periods.length > 0
    ? escapeDiscordText(truncateString(periods.join('\n')))
    : deadline;
};

const createPost = async (
  { date, title, url }: Call,
  accentColor: number | undefined,
): Promise<PostData> => {
  const $ = await fetchPage(url);
  const { lines } = readPlainContent(
    $('.blog-content').first().html() ?? '',
    url,
    title,
  );
  const text = escapeLinkText(truncateString(title, MAX_TITLE_LENGTH));
  const period = formatPeriod(lines, date);
  const component = new ContainerBuilder().addTextDisplayComponents((display) =>
    display.setContent(
      heading(hyperlink(text, encodeLink(url)), HeadingLevel.Two),
    ),
  );

  if (period !== undefined) {
    component.addTextDisplayComponents((display) => display.setContent(period));
  }

  if (accentColor !== undefined) component.setAccentColor(accentColor);

  return { component, id: null };
};

/**
 * Announces the calls of the Ministry of Education and Science for student
 * dorms, meals and state scholarships, and its reminders to apply for them.
 */
export class MonStrategy implements ScraperStrategy {
  public async getChanges({
    accentColor,
    link,
    scraperId,
  }: StrategyContext): Promise<StrategyResult> {
    const seenIds = getSeenPostIds(scraperId);
    const [notices, ...lists] = await Promise.all([
      fetchCalls(NOTICE_LIST, link, seenIds),
      ...CALL_LISTS.map((list) => fetchCalls(list, link, seenIds)),
    ]);
    const calls = lists.flat();
    const items = [...calls, ...notices];
    const isBaseline =
      getSnapshot(scraperId, BASELINE_SNAPSHOT_KEY) === undefined;
    const newCalls = isBaseline
      ? []
      : findForStudents(calls, notices)
          .filter(
            (call, index, all) =>
              !isSeen(call, seenIds) &&
              // The ministry sometimes uploads the same call twice.
              !isSeen(
                call,
                new Set(all.slice(0, index).flatMap(({ ids }) => ids)),
              ),
          )
          // The newest is first in each list.
          .toReversed()
          .toSorted((a, b) => collator.compare(a.date, b.date));

    return {
      commit: () => {
        // All of them are saved, to know which page is the last with new ones.
        markPostsSeen(
          scraperId,
          items.flatMap(({ ids }) => ids),
        );

        if (isBaseline) setSnapshot(scraperId, BASELINE_SNAPSHOT_KEY, 'done');
      },
      itemsFound: items.length,
      posts: await Promise.all(
        newCalls.map((call) => createPost(call, accentColor)),
      ),
    };
  }
}
