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
import { getSeenPostIds, markPostsSeen } from '../../utils/cache.js';
import { ERROR_MESSAGES, USER_AGENT } from '../../utils/constants.js';
import { fetchWithTimeout } from '../../utils/fetch.js';
import { HttpError } from '../../utils/http-error.js';
import { logger } from '../../utils/logger.js';

const NO_CHANGES: StrategyResult = {
  commit: () => {},
  posts: [],
};

export abstract class HtmlStrategy implements ScraperStrategy {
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

    const posts = this.getPostsFromDom($, context.maxPosts);
    const seenIds = getSeenPostIds(context.scraperId);
    const allIds = posts.map((post) => this.getId($(post)));

    if (allIds.every((id) => id === null || seenIds.has(id))) {
      return { ...NO_CHANGES, itemsFound: posts.length };
    }

    const newPosts: PostData[] = [];

    for (const post of posts.toReversed()) {
      const data = this.getPostData($(post), context.accentColor);

      if (data.id === null) {
        logger.error(
          `[${context.scraperId}] Post ID not found; skipping malformed post`,
        );

        continue;
      }

      if (seenIds.has(data.id)) {
        continue;
      }

      newPosts.push(data);
    }

    return {
      commit: () => {
        markPostsSeen(context.scraperId, allIds);
      },
      itemsFound: posts.length,
      posts: newPosts,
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

  private async fetchHtml(context: StrategyContext): Promise<string> {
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
      return await response.text();
    } catch (error) {
      throw new Error(ERROR_MESSAGES.fetchParseFailed, { cause: error });
    }
  }

  private getPostsFromDom($: CheerioAPI, maxPosts: number): Element[] {
    const posts = $(this.postsSelector)
      .filter((_, element): element is Element =>
        ['script', 'style', 'tag'].includes(element.type),
      )
      .toArray();
    const lastPosts = posts.slice(0, maxPosts);

    if (lastPosts.length === 0) {
      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    return lastPosts;
  }
}
