import type { Cheerio, CheerioAPI } from 'cheerio';

import * as cheerio from 'cheerio';
import { CasAuthentication, type Service } from 'finki-auth';

import type { CheerioElement as Element } from '../../lib/Html.js';
import type { PostData } from '../../lib/Post.js';
import type {
  ScraperStrategy,
  StrategyContext,
  StrategyResult,
} from '../../lib/Scraper.js';

import { getConfigProperty } from '../../configuration/config.js';
import {
  getSeenPostIds,
  getSnapshot,
  markPostsSeen,
  setSnapshot,
} from '../../utils/cache.js';
import { ERROR_MESSAGES, USER_AGENT } from '../../utils/constants.js';
import { fetchWithTimeout, readStart } from '../../utils/fetch.js';
import { HttpError } from '../../utils/http-error.js';
import { logger } from '../../utils/logger.js';

const BASELINE_SNAPSHOT_KEY = 'html-page-baseline';
// How far down a page to look for the last seen post after a long outage.
const MAX_CATCH_UP_POSTS = 100;

type PageEntry = {
  element: Element;
  id: null | string;
};

type PostSelection = {
  commitIds: Array<null | string>;
  isBaseline: boolean;
  posts: PageEntry[];
  total: number;
};

// Newest posts first. When all of them are new, older ones may have been missed,
// so everything above the last seen post is included.
const selectNewest = (
  entries: PageEntry[],
  seenIds: Set<string>,
  maxPosts: number,
): PageEntry[] => {
  const lastSeenIndex = entries
    .slice(0, MAX_CATCH_UP_POSTS)
    .findIndex(({ id }) => id !== null && seenIds.has(id));

  return entries.slice(0, Math.max(maxPosts, lastSeenIndex));
};

export abstract class HtmlStrategy implements ScraperStrategy {
  // For long pages with the newest posts first: how many bytes to read. It has
  // to cover well over `MAX_CATCH_UP_POSTS` posts, as the last one may be cut.
  public maxPageSize: number | undefined = undefined;

  // When false, new posts can appear anywhere on the page, so the whole page is
  // checked and `maxPosts` only limits how many are posted per run.
  public newestFirst = true;

  public abstract postsSelector: string;

  public async getCasAuthCookie(service: Service): Promise<string> {
    const credentials = getConfigProperty('credentials');

    if (credentials === undefined) {
      throw new Error(
        'Credentials are not defined. Please check your configuration.',
      );
    }

    const auth = new CasAuthentication({
      ...credentials,
      userAgent: USER_AGENT,
    });

    await auth.authenticate(service);

    return auth.buildCookieHeader(service);
  }

  public async getChanges(context: StrategyContext): Promise<StrategyResult> {
    const response = await this.fetchHtml(context);
    const $ = cheerio.load(response);

    const elements = this.getPostsFromDom($);
    const seenIds = getSeenPostIds(context.scraperId);
    const { commitIds, isBaseline, posts, total } = this.selectPosts(
      elements.map((element) => ({
        element,
        id: this.getId($(element)),
      })),
      seenIds,
      context,
    );

    const newPosts = posts.filter(({ id }) => id !== null && !seenIds.has(id));
    // Post oldest first, or in page order when the page is not chronological.
    const orderedPosts = this.newestFirst ? newPosts.toReversed() : newPosts;

    return {
      commit: () => {
        markPostsSeen(context.scraperId, commitIds);

        if (isBaseline) {
          setSnapshot(context.scraperId, BASELINE_SNAPSHOT_KEY, 'done');
        }
      },
      itemsFound: total,
      posts: orderedPosts.map(({ element }) =>
        this.getPostData($(element), context.accentColor),
      ),
    };
  }

  public abstract getId($element: Cheerio<Element>): null | string;

  public abstract getPostData(
    $element: Cheerio<Element>,
    accentColor?: number,
  ): PostData;

  public getRequestInit(cookie: string | undefined): RequestInit | undefined {
    if (cookie === undefined) {
      return undefined;
    }

    return {
      credentials: 'include',
      headers: {
        Cookie: cookie,
      },
    };
  }

  protected async fetchHtml(context: StrategyContext): Promise<string> {
    const requestInit = this.getRequestInit(context.cookie);

    let response: Response;

    try {
      response = await fetchWithTimeout(context.link, requestInit);
    } catch (error) {
      throw new Error(ERROR_MESSAGES.fetchFailed, { cause: error });
    }

    if (response.status !== 200) {
      throw new HttpError(
        response.status,
        `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
      );
    }

    try {
      return await (this.maxPageSize === undefined
        ? response.text()
        : readStart(response, this.maxPageSize));
    } catch (error) {
      throw new Error(ERROR_MESSAGES.fetchParseFailed, { cause: error });
    }
  }

  protected getPostsFromDom($: CheerioAPI): Element[] {
    const posts = $(this.postsSelector)
      .filter((_, element): element is Element =>
        ['script', 'style', 'tag'].includes(element.type),
      )
      .toArray();

    if (posts.length === 0) {
      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    return posts;
  }

  private selectPosts(
    entries: PageEntry[],
    seenIds: Set<string>,
    { maxPosts, scraperId }: StrategyContext,
  ): PostSelection {
    const checked = this.newestFirst
      ? selectNewest(entries, seenIds, maxPosts)
      : entries;
    const missingIds = checked.filter(({ id }) => id === null).length;

    if (missingIds === checked.length) {
      throw new Error(ERROR_MESSAGES.postIdsNotFound);
    }
    if (missingIds > 0) {
      logger.error(
        `[${scraperId}] Post ID not found; skipping ${missingIds} malformed post(s)`,
      );
    }

    const total = checked.length;

    if (this.newestFirst) {
      return {
        commitIds: checked.map(({ id }) => id),
        isBaseline: false,
        posts: checked,
        total,
      };
    }

    // The first whole-page run records everything below `maxPosts` without
    // posting it, so existing posts are not announced as new.
    if (getSnapshot(scraperId, BASELINE_SNAPSHOT_KEY) === undefined) {
      return {
        commitIds: checked.map(({ id }) => id),
        isBaseline: true,
        posts: checked.slice(0, maxPosts),
        total,
      };
    }

    const posts = checked
      .filter(({ id }) => id !== null && !seenIds.has(id))
      .slice(0, maxPosts);

    return {
      commitIds: posts.map(({ id }) => id),
      isBaseline: false,
      posts,
      total,
    };
  }
}
