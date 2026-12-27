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
  escapeLinkText,
  truncateString,
} from '../utils/components.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';

const BASELINE_SNAPSHOT_KEY = 'calls-baseline';
const MAX_TITLE_LENGTH = 300;
// Latin letters that are typed in Cyrillic words by mistake.
const LOOKALIKES: Record<string, string> = {
  A: 'А',
  B: 'В',
  C: 'С',
  E: 'Е',
  H: 'Н',
  J: 'Ј',
  K: 'К',
  M: 'М',
  O: 'О',
  P: 'Р',
  T: 'Т',
  X: 'Х',
};
const WORD_REGEX = /\p{Letter}+/gu;
const CYRILLIC_REGEX = /\p{Script=Cyrillic}/u;
const CALL_REGEX = /конкурс|повик/iu;
const STUDENT_REGEX = /студент/iu;
const NAMES = new Map([
  ['ЕРАЗМУС', 'Еразмус'],
  ['ЕУ', 'ЕУ'],
  ['УКИМ', 'УКИМ'],
]);

type Call = { ids: string[]; title: string; url: string };

const normalize = (text: string): string =>
  text
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .replaceAll(WORD_REGEX, (word) =>
      CYRILLIC_REGEX.test(word)
        ? word.replaceAll(/[A-Z]/gu, (letter) => LOOKALIKES[letter] ?? letter)
        : word,
    );

// Titles are in capital letters, which are hard to read.
const formatTitle = (title: string): string => {
  if (title !== title.toUpperCase()) return title;

  const text = title.replaceAll(WORD_REGEX, (word) =>
    CYRILLIC_REGEX.test(word) ? (NAMES.get(word) ?? word.toLowerCase()) : word,
  );

  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
};

const fetchCalls = async (link: string): Promise<Call[]> => {
  const response = await fetchWithTimeout(link);

  if (!response.ok) {
    throw new HttpError(
      response.status,
      `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
    );
  }

  const $ = cheerio.load(await response.text());

  return $('.entry-content a[href]')
    .map((_, element) => ({
      href: $(element).attr('href') ?? '',
      title: normalize($(element).text()),
    }))
    .filter(
      (_, { title }) => CALL_REGEX.test(title) && STUDENT_REGEX.test(title),
    )
    .map((_, { href, title }) => {
      const url = new URL(href, link).href;

      return { ids: [url, `title:${title.toLowerCase()}`], title, url };
    })
    .toArray();
};

const createPost = (
  { title, url }: Call,
  link: string,
  accentColor: number | undefined,
): PostData => {
  const text = escapeLinkText(
    truncateString(formatTitle(title), MAX_TITLE_LENGTH),
  );
  const component = new ContainerBuilder().addTextDisplayComponents(
    (display) =>
      display.setContent(
        heading(hyperlink(text, encodeLink(url)), HeadingLevel.Two),
      ),
    (display) =>
      display.setContent(
        `Документите за пријавување се на ${hyperlink('страницата на УКИМ', encodeLink(link))}.`,
      ),
  );

  if (accentColor !== undefined) component.setAccentColor(accentColor);

  return { component, id: null };
};

/**
 * Announces the Erasmus+ calls for students of the university. A call is known
 * by its document and its title, so changing one of them does not repeat it.
 */
export class ErasmusStrategy implements ScraperStrategy {
  public async getChanges({
    accentColor,
    link,
    scraperId,
  }: StrategyContext): Promise<StrategyResult> {
    const calls = await fetchCalls(link);

    // Old calls stay on the page.
    if (calls.length === 0) {
      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    const isBaseline =
      getSnapshot(scraperId, BASELINE_SNAPSHOT_KEY) === undefined;
    const seenIds = getSeenPostIds(scraperId);
    const newCalls = isBaseline
      ? []
      : calls.filter(({ ids }) => ids.every((id) => !seenIds.has(id)));

    return {
      commit: () => {
        markPostsSeen(
          scraperId,
          calls.flatMap(({ ids }) => ids),
        );

        if (isBaseline) setSnapshot(scraperId, BASELINE_SNAPSHOT_KEY, 'done');
      },
      itemsFound: calls.length,
      // The newest is first on the page.
      posts: newCalls
        .toReversed()
        .map((call) => createPost(call, link, accentColor)),
    };
  }
}
