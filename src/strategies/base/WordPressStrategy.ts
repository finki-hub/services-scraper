import * as cheerio from 'cheerio';
import {
  ContainerBuilder,
  heading,
  HeadingLevel,
  hyperlink,
  TextDisplayBuilder,
} from 'discord.js';
import { z } from 'zod';

import type { PostData } from '../../lib/Post.js';
import type {
  ScraperStrategy,
  StrategyContext,
  StrategyResult,
} from '../../lib/Scraper.js';

import {
  getLatestLegacySeenAt,
  getSeenPostIds,
  getSnapshot,
  markPostsSeen,
  setSnapshot,
  setSnapshots,
} from '../../utils/cache.js';
import { escapeDiscordText, truncateString } from '../../utils/components.js';
import { ERROR_MESSAGES } from '../../utils/constants.js';
import { fetchWithTimeout } from '../../utils/fetch.js';
import { HttpError } from '../../utils/http-error.js';
import {
  parseWordPressPage,
  type WordPressItem,
  type WordPressPage,
} from './WordPressResponse.js';

const API_BASE_URL = 'https://finki.ukim.mk/wp-json/wp/v2';
const MAX_PAGE_SIZE = 100;
const MIGRATION_SNAPSHOT_KEY = 'wordpress-rest-cutover';
const MigrationCutoffSchema = z.coerce.number().int().nonnegative();
const PAGINATION_CHANGED_ERROR =
  'WordPress collection changed during pagination';
const PAGINATION_REPEATED_ERROR = 'WordPress repeated a pagination page';

const validatePaginationPage = (
  page: WordPressPage,
  collectionTotal: number | undefined,
  pageFingerprints: Set<string>,
): number | undefined => {
  if (
    collectionTotal !== undefined &&
    page.total !== undefined &&
    collectionTotal !== page.total
  ) {
    throw new Error(PAGINATION_CHANGED_ERROR);
  }

  const pageFingerprint = page.items.map(({ id }) => id).join(',');

  if (pageFingerprints.has(pageFingerprint)) {
    throw new Error(PAGINATION_REPEATED_ERROR);
  }

  pageFingerprints.add(pageFingerprint);

  return collectionTotal ?? page.total;
};

const plainText = (html: string): string =>
  cheerio.load(html).root().text().replaceAll(/\s+/gu, ' ').trim();

export abstract class WordPressStrategy implements ScraperStrategy {
  public abstract collection: string;

  public includeContent = true;

  // For collections whose posts get reused: a new title on a known post is
  // announced again.
  public notifyTitleChanges = false;

  public async getChanges(context: StrategyContext): Promise<StrategyResult> {
    const seenIds = getSeenPostIds(context.scraperId);
    const savedCutoff = getSnapshot(context.scraperId, MIGRATION_SNAPSHOT_KEY);
    const isInitialMigration = savedCutoff === undefined;
    const migrationCutoff = isInitialMigration
      ? getLatestLegacySeenAt(context.scraperId)
      : MigrationCutoffSchema.parse(savedCutoff);
    const items = await this.fetchItems(
      context.maxPosts,
      isInitialMigration ? migrationCutoff : undefined,
    );
    const ids = items.map((item) => this.getId(item));
    const posts = items
      .filter(
        (item) =>
          (!seenIds.has(this.getId(item)) &&
            (migrationCutoff === undefined ||
              item.date_gmt > migrationCutoff)) ||
          this.hasTitleChanged(context.scraperId, item),
      )
      .toReversed()
      .map((item) => this.getPostData(item));

    return {
      commit: () => {
        markPostsSeen(context.scraperId, ids);

        if (this.notifyTitleChanges) {
          setSnapshots(
            context.scraperId,
            Object.fromEntries(
              items.map((item) => [
                this.getTitleKey(item),
                this.getTitle(item),
              ]),
            ),
          );
        }

        if (isInitialMigration && migrationCutoff !== undefined) {
          setSnapshot(
            context.scraperId,
            MIGRATION_SNAPSHOT_KEY,
            String(migrationCutoff),
          );
        }
      },
      itemsFound: items.length,
      posts,
    };
  }

  protected getPostData(item: WordPressItem): PostData {
    const title = escapeDiscordText(truncateString(this.getTitle(item)));
    const textDisplayComponents = [
      new TextDisplayBuilder().setContent(
        this.includeContent
          ? heading(hyperlink(title, item.link), HeadingLevel.Three)
          : heading(hyperlink(title, item.link), HeadingLevel.Two),
      ),
    ];

    if (this.includeContent) {
      const content = plainText(item.content?.rendered ?? '');
      textDisplayComponents.push(
        new TextDisplayBuilder().setContent(
          content === ''
            ? 'Нема опис.'
            : escapeDiscordText(truncateString(content)),
        ),
      );
    }

    const image = item._embedded?.['wp:featuredmedia']?.[0]?.source_url;

    return {
      component:
        image === undefined
          ? new ContainerBuilder().addTextDisplayComponents(
              textDisplayComponents,
            )
          : new ContainerBuilder().addSectionComponents((section) =>
              section
                .addTextDisplayComponents(textDisplayComponents)
                .setThumbnailAccessory((thumbnail) => thumbnail.setURL(image)),
            ),
      id: this.getId(item),
    };
  }

  private async fetchItems(
    maxPosts: number,
    migrationCutoff: number | undefined,
  ): Promise<WordPressItem[]> {
    const items = new Map<string, WordPressItem>();
    const pageFingerprints = new Set<string>();
    let collectionTotal: number | undefined;
    let offset = 0;

    while (true) {
      if (migrationCutoff === undefined && items.size >= maxPosts) {
        break;
      }

      const pageSize =
        migrationCutoff === undefined
          ? Math.min(MAX_PAGE_SIZE, maxPosts - items.size)
          : MAX_PAGE_SIZE;
      const after =
        migrationCutoff === undefined
          ? ''
          : `&after=${encodeURIComponent(
              // eslint-disable-next-line unicorn/prefer-temporal -- Temporal is unavailable in the supported Node runtime
              new Date(migrationCutoff * 1_000).toISOString(),
            )}`;
      const url = `${API_BASE_URL}/${this.collection}?per_page=${pageSize}&offset=${offset}&_embed=1${after}`;
      const page = await this.fetchPage(url);
      const pageItems = page.items;
      collectionTotal = validatePaginationPage(
        page,
        collectionTotal,
        pageFingerprints,
      );
      offset += pageItems.length;

      for (const item of pageItems) {
        items.set(this.getId(item), item);
      }

      if (
        pageItems.length < pageSize ||
        (collectionTotal !== undefined && offset >= collectionTotal)
      ) {
        break;
      }
    }

    if (migrationCutoff === undefined && items.size === 0) {
      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    return items.values().toArray();
  }

  private async fetchPage(url: string): Promise<WordPressPage> {
    let response: Response;

    try {
      response = await fetchWithTimeout(url);
    } catch (error) {
      throw new Error(ERROR_MESSAGES.fetchFailed, { cause: error });
    }

    if (!response.ok) {
      throw new HttpError(
        response.status,
        `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
      );
    }

    return parseWordPressPage(response);
  }

  private getId(item: WordPressItem): string {
    return `wordpress:${this.collection}:${item.id}`;
  }

  private getTitle(item: WordPressItem): string {
    return plainText(item.title.rendered) || '?';
  }

  private getTitleKey(item: WordPressItem): string {
    return `title:${this.getId(item)}`;
  }

  // A post without a saved title is baselined silently on commit.
  private hasTitleChanged(scraperId: string, item: WordPressItem): boolean {
    if (!this.notifyTitleChanges) return false;

    const savedTitle = getSnapshot(scraperId, this.getTitleKey(item));

    return savedTitle !== undefined && savedTitle !== this.getTitle(item);
  }
}
