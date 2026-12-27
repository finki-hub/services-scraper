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

// The highest course ID on the first run.
const BASELINE_SNAPSHOT_KEY = 'courses-baseline-id';
// Lists are split into pages of 20 by default.
const PAGE_SIZE = 1_000;
const MAX_NAME_LENGTH = 300;
const MAX_LIST_LENGTH = 3_000;
// The semester at the end of a name, which its category already says.
const SEMESTER_REGEX = /-\d{4}\/\d{4}\/[LZ]$/u;

type Category = { name: string; url: string };
type Course = { id: string; name: string; url: string };

const normalize = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

const fetchCategory = async (link: string): Promise<cheerio.CheerioAPI> => {
  const url = new URL(link);
  url.searchParams.set('perpage', String(PAGE_SIZE));
  const response = await fetchWithTimeout(url.href);

  if (!response.ok) {
    throw new HttpError(
      response.status,
      `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
    );
  }

  return cheerio.load(await response.text());
};

const fetchCategories = async (link: string): Promise<Category[]> => {
  const $ = await fetchCategory(link);

  return $('.categoryname a[href]')
    .map((_, element) => {
      const url = new URL($(element).attr('href') ?? '', link);

      return { name: normalize($(element).text()), url: url.href };
    })
    .toArray();
};

const fetchCourses = async (category: Category): Promise<Course[]> => {
  const $ = await fetchCategory(category.url);

  return $('.coursebox[data-courseid]')
    .map((_, element) => {
      const $link = $(element).find('.coursename a[href]').first();

      return {
        id: $(element).attr('data-courseid') ?? '',
        name: normalize($link.text()),
        url: new URL($link.attr('href') ?? '', category.url).href,
      };
    })
    .filter((_, { id, name }) => id !== '' && name !== '')
    .toArray();
};

// Hundreds of courses can be created at once, so each post lists many of them.
const createPosts = (
  category: Category,
  courses: Course[],
  accentColor: number | undefined,
): PostData[] => {
  const lists: string[] = [];

  for (const { name, url } of courses) {
    const text = escapeLinkText(
      truncateString(
        name.replace(SEMESTER_REGEX, '').trimEnd(),
        MAX_NAME_LENGTH,
      ),
    );
    const line = `- ${hyperlink(text, encodeLink(url))}`;
    const list = lists.at(-1);

    if (list === undefined || list.length + line.length >= MAX_LIST_LENGTH) {
      lists.push(line);
    } else {
      lists[lists.length - 1] = `${list}\n${line}`;
    }
  }

  return lists.map((list) => {
    const component = new ContainerBuilder().addTextDisplayComponents(
      (display) =>
        display.setContent(
          heading(
            hyperlink(
              `Нови курсеви: ${escapeLinkText(category.name)}`,
              encodeLink(category.url),
            ),
            HeadingLevel.Two,
          ),
        ),
      (display) => display.setContent(list),
    );

    if (accentColor !== undefined) component.setAccentColor(accentColor);

    return { component, id: null };
  });
};

/**
 * Announces courses created on Courses, in any category. IDs only increase, so
 * older courses that are moved or shown again are not mistaken for new ones.
 */
export class NewCoursesStrategy implements ScraperStrategy {
  public async getChanges({
    accentColor,
    link,
    scraperId,
  }: StrategyContext): Promise<StrategyResult> {
    const categories = await fetchCategories(link);
    const lists = await Promise.all(
      categories.map(async (category) => ({
        category,
        courses: await fetchCourses(category),
      })),
    );
    const ids = lists.flatMap(({ courses }) => courses.map(({ id }) => id));

    // A category may be empty, but not all of them.
    if (ids.length === 0) {
      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    const baseline = getSnapshot(scraperId, BASELINE_SNAPSHOT_KEY);
    const seenIds = getSeenPostIds(scraperId);

    return {
      commit: () => {
        markPostsSeen(scraperId, ids);

        if (baseline === undefined) {
          setSnapshot(
            scraperId,
            BASELINE_SNAPSHOT_KEY,
            String(Math.max(...ids.map(Number))),
          );
        }
      },
      itemsFound: ids.length,
      posts:
        baseline === undefined
          ? []
          : lists.flatMap(({ category, courses }) =>
              createPosts(
                category,
                courses.filter(
                  ({ id }) => !seenIds.has(id) && Number(id) > Number(baseline),
                ),
                accentColor,
              ),
            ),
    };
  }
}
