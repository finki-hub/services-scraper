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
  truncateString,
} from '../utils/components.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';

const BASELINE_SNAPSHOT_KEY = 'courses-baseline';
const SEMESTER_REGEX = /^\d{4}-\d{2} /u;
// The next semester is prepared while the current one is still in use.
const CHECKED_SEMESTERS = 2;
// Lists are split into pages of 20 by default.
const PAGE_SIZE = 1_000;
const MAX_NAME_LENGTH = 300;
const MAX_LIST_LENGTH = 3_000;

type Course = { id: string; name: string; url: string };
type Semester = { id: number; name: string; url: string };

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

const fetchSemesters = async (link: string): Promise<Semester[]> => {
  const $ = await fetchCategory(link);

  return $('.categoryname a[href]')
    .map((_, element) => {
      const url = new URL($(element).attr('href') ?? '', link);

      return {
        id: Number(url.searchParams.get('categoryid')),
        name: normalize($(element).text()),
        url: url.href,
      };
    })
    .filter((_, { id, name }) => id > 0 && SEMESTER_REGEX.test(name))
    .toArray()
    .toSorted((left, right) => right.id - left.id)
    .slice(0, CHECKED_SEMESTERS);
};

const fetchCourses = async (semester: Semester): Promise<Course[]> => {
  const $ = await fetchCategory(semester.url);

  return $('.coursebox[data-courseid]')
    .map((_, element) => {
      const $link = $(element).find('.coursename a[href]').first();

      return {
        id: $(element).attr('data-courseid') ?? '',
        name: normalize($link.text()),
        url: new URL($link.attr('href') ?? '', semester.url).href,
      };
    })
    .filter((_, { id, name }) => id !== '' && name !== '')
    .toArray();
};

// Hundreds of courses can be created at once, so each post lists many of them.
const createPosts = (
  semester: Semester,
  courses: Course[],
  accentColor: number | undefined,
): PostData[] => {
  const lists: string[] = [];

  for (const { name, url } of courses) {
    const text = escapeDiscordText(truncateString(name, MAX_NAME_LENGTH));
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
              `Нови курсеви: ${escapeDiscordText(semester.name)}`,
              encodeLink(semester.url),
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
 * Announces courses created on Courses for the two latest semesters.
 */
export class NewCoursesStrategy implements ScraperStrategy {
  public async getChanges({
    accentColor,
    link,
    scraperId,
  }: StrategyContext): Promise<StrategyResult> {
    const semesters = await fetchSemesters(link);
    const lists = await Promise.all(
      semesters.map(async (semester) => ({
        courses: await fetchCourses(semester),
        semester,
      })),
    );
    const ids = lists.flatMap(({ courses }) => courses.map(({ id }) => id));

    // A semester may still be empty, but not all of them.
    if (ids.length === 0) {
      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    const isBaseline =
      getSnapshot(scraperId, BASELINE_SNAPSHOT_KEY) === undefined;
    const seenIds = getSeenPostIds(scraperId);

    return {
      commit: () => {
        markPostsSeen(scraperId, ids);

        if (isBaseline) setSnapshot(scraperId, BASELINE_SNAPSHOT_KEY, 'done');
      },
      itemsFound: ids.length,
      posts: isBaseline
        ? []
        : lists.flatMap(({ courses, semester }) =>
            createPosts(
              semester,
              courses.filter(({ id }) => !seenIds.has(id)),
              accentColor,
            ),
          ),
    };
  }
}
