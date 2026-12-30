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
import { toLocalDate } from '../../utils/calendar.js';
import { escapeLinkText, truncateString } from '../../utils/components.js';
import { ERROR_MESSAGES } from '../../utils/constants.js';
import {
  type ContentChange,
  createContentChangeComponent,
  getContentChange,
  type SavedContent,
} from '../../utils/content-changes.js';
import { formatDeadline } from '../../utils/deadlines.js';
import { fetchWithTimeout } from '../../utils/fetch.js';
import {
  formatHtmlContent,
  readPlainContent,
} from '../../utils/html-content.js';
import { HttpError } from '../../utils/http-error.js';
import { logger } from '../../utils/logger.js';
import { findPictures, includesPicture } from '../../utils/pictures.js';
import { StableChanges } from '../../utils/stable-changes.js';
import {
  parseWordPressPage,
  type WordPressItem,
  type WordPressPage,
} from './WordPressResponse.js';

const API_BASE_URL = 'https://finki.ukim.mk/wp-json/wp/v2';
const MAX_PAGE_SIZE = 100;
// Leaves room for the text and links in a Discord message.
const MAX_TITLE_LENGTH = 300;
// Used by the site for posts without an image.
const PLACEHOLDER_IMAGE = 'finki-default-featured-image';
const CONTENTS_SNAPSHOT_KEY = 'contents';
const ContentsSchema = z.record(
  z.string(),
  z.object({
    facts: z.string().optional(),
    html: z.string(),
    title: z.string(),
  }),
);
// More at once means that the whole site changed, not the posts.
const MAX_EDITS = 5;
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

// Where posts really lead, for collections whose own pages are empty.
export type ContentLinks = {
  byTitle: ReadonlyMap<string, string>;
  fallback: string;
};

export type PostDetail = {
  // Compared to find edits, so it must not depend on how it is shown.
  facts?: string;
  // Shown instead of the deadline in the text.
  isDeadline?: boolean;
  // Edits of what is over are not announced.
  isOver: boolean;
  // Shown under the title.
  line: string;
};

type Edit = {
  change: ContentChange;
  content: SavedContent;
  // Shown under the title.
  facts: string[];
  id: string;
  isOver: boolean;
  isStable: boolean;
  link: string;
};

type PostDetails = ReadonlyMap<number, PostDetail>;

export abstract class WordPressStrategy implements ScraperStrategy {
  public abstract collection: string;

  // What changed when the facts of a post did.
  public factsLabel = 'Изменет датум или место';

  public includeContent = true;

  public maxTextLength = 500;

  // Whether edits of known posts are announced.
  public reportsEdits = false;

  private readonly edits = new StableChanges();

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
    const contentLinks = await this.fetchContentLinks();
    const ids = items.map((item) => this.getId(item));
    const newItems = items
      .filter(
        (item) =>
          (!seenIds.has(this.getId(item)) &&
            (migrationCutoff === undefined ||
              item.date_gmt > migrationCutoff)) ||
          this.isReused(context.scraperId, item, contentLinks),
      )
      .toReversed();
    // Edits can be in the details of known posts too.
    const detailedItems = this.reportsEdits ? items : newItems;
    const details: PostDetails =
      detailedItems.length > 0
        ? await this.fetchDetails(detailedItems)
        : new Map();
    const posts = newItems.map((item) =>
      this.getPostData(
        contentLinks === undefined
          ? item
          : {
              ...item,
              link:
                contentLinks.byTitle.get(this.getTitle(item)) ??
                contentLinks.fallback,
            },
        details.get(item.id),
      ),
    );
    // A response without all contents says nothing about edits.
    const edits =
      this.reportsEdits && items.every(({ content }) => content !== undefined)
        ? this.getEdits(context.scraperId, { details, items, newItems })
        : undefined;

    return {
      commit: () => {
        markPostsSeen(context.scraperId, ids);

        if (edits !== undefined) {
          setSnapshot(
            context.scraperId,
            CONTENTS_SNAPSHOT_KEY,
            JSON.stringify(edits.contents),
          );
        }

        if (contentLinks !== undefined) {
          this.saveContent(context.scraperId, items, contentLinks);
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
      posts: [...posts, ...(edits?.posts ?? [])],
    };
  }

  // Collections that return links also have their known posts announced again
  // when the title or link changes, because those posts get reused.
  protected fetchContentLinks(): Promise<ContentLinks | undefined> {
    return Promise.resolve(undefined);
  }

  // By post ID, for collections with facts that are not part of the content.
  protected fetchDetails(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Used by collections with details
    _items: readonly WordPressItem[],
  ): Promise<PostDetails> {
    return Promise.resolve(new Map());
  }

  protected getPostData(item: WordPressItem, detail?: PostDetail): PostData {
    const title = escapeLinkText(
      truncateString(this.getTitle(item), MAX_TITLE_LENGTH),
    );
    const titleText = this.includeContent
      ? heading(hyperlink(title, item.link), HeadingLevel.Three)
      : heading(hyperlink(title, item.link), HeadingLevel.Two);
    const deadline =
      this.includeContent && detail?.isDeadline !== true
        ? this.getDeadline(item)
        : undefined;
    const textDisplayComponents = [
      new TextDisplayBuilder().setContent(
        [titleText, detail?.line, deadline]
          .filter((line) => line !== undefined)
          .join('\n'),
      ),
    ];

    if (this.includeContent) {
      const { links, text } = formatHtmlContent(
        item.content?.rendered ?? '',
        item.link,
        {
          maxLength: this.maxTextLength,
          moreUrl: item.link,
          title: this.getTitle(item),
        },
      );
      textDisplayComponents.push(
        ...[text, links]
          .filter((part) => part !== '')
          .map((part) => new TextDisplayBuilder().setContent(part)),
      );
    }

    const image = item._embedded?.['wp:featuredmedia']?.[0]?.source_url;
    const pictures = this.includeContent
      ? findPictures(item.content?.rendered ?? '', item.link)
      : [];
    const component =
      image === undefined ||
      image.includes(PLACEHOLDER_IMAGE) ||
      // It is shown larger with the other pictures.
      includesPicture(pictures, image)
        ? new ContainerBuilder().addTextDisplayComponents(textDisplayComponents)
        : new ContainerBuilder().addSectionComponents((section) =>
            section
              .addTextDisplayComponents(textDisplayComponents)
              .setThumbnailAccessory((thumbnail) => thumbnail.setURL(image)),
          );

    if (pictures.length > 0) {
      component.addMediaGalleryComponents((gallery) =>
        gallery.addItems(pictures.map((url) => ({ media: { url } }))),
      );
    }

    return { component, id: this.getId(item) };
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

  // Posts without saved content are baselined silently on commit.
  private findEdits(
    previous: Readonly<Record<string, SavedContent>>,
    items: WordPressItem[],
    details: PostDetails,
  ): { contents: Record<string, SavedContent>; edits: Edit[] } {
    const contents: Record<string, SavedContent> = {};
    const edits: Edit[] = [];

    for (const item of items.toReversed()) {
      const id = this.getId(item);
      const known = previous[id];
      const detail = details.get(item.id);
      const content = {
        // While they are missing, keep the last ones known.
        facts: detail?.facts ?? known?.facts,
        html: item.content?.rendered ?? '',
        title: this.getTitle(item),
      };
      const change =
        known &&
        getContentChange(known, content, {
          base: item.link,
          factsLabel: this.factsLabel,
        });

      if (known === undefined || change === undefined) {
        this.edits.forget(id);
        contents[id] = content;
      } else {
        const isStable = this.edits.isStable(id, change.fingerprint);
        contents[id] = known;
        edits.push({
          change,
          content,
          facts: [
            detail?.line,
            detail?.isDeadline === true
              ? undefined
              : this.getDeadline(item, known),
          ].filter((line) => line !== undefined),
          id,
          isOver: detail?.isOver ?? false,
          isStable,
          link: item.link,
        });
      }
    }

    return { contents, edits };
  }

  private getDeadline(
    item: WordPressItem,
    previous?: SavedContent,
  ): string | undefined {
    const { lines } = readPlainContent(
      item.content?.rendered ?? '',
      item.link,
      this.getTitle(item),
    );
    const previousLines =
      previous &&
      readPlainContent(previous.html, item.link, previous.title).lines;

    return formatDeadline(
      lines,
      toLocalDate(item.date_gmt * 1_000),
      previousLines,
    );
  }

  private getEdits(
    scraperId: string,
    {
      details,
      items,
      newItems,
    }: {
      details: PostDetails;
      items: WordPressItem[];
      newItems: readonly WordPressItem[];
    },
  ): { contents: Record<string, SavedContent>; posts: PostData[] } {
    const saved = getSnapshot(scraperId, CONTENTS_SNAPSHOT_KEY);
    const previous =
      saved === undefined ? {} : ContentsSchema.parse(JSON.parse(saved));
    const newIds = new Set(newItems.map((item) => this.getId(item)));
    const { contents, edits } = this.findEdits(
      Object.fromEntries(
        Object.entries(previous).filter(([id]) => !newIds.has(id)),
      ),
      items,
      details,
    );

    // Edits that have not settled count too, and a change to the whole site is
    // saved only when it is over, so that no part of it is announced.
    const isBulk = edits.length > MAX_EDITS;
    const settled =
      isBulk && edits.some(({ isStable }) => !isStable)
        ? []
        : edits.filter(({ isStable }) => isStable);

    for (const { content, id } of settled) contents[id] = content;

    if (isBulk && settled.length > 0) {
      logger.warn(`[${scraperId}] Ignored ${settled.length} edits at once`);

      return { contents, posts: [] };
    }

    return {
      contents,
      posts: settled
        .filter(
          ({ change, isOver }) =>
            !isOver &&
            change.sections.some(([, entries]) => entries.length > 0),
        )
        .map(({ change, content, facts, link }) => ({
          component: createContentChangeComponent(content.title, link, {
            facts,
            sections: change.sections,
          }),
          id: null,
        })),
    };
  }

  private getId(item: WordPressItem): string {
    return `wordpress:${this.collection}:${item.id}`;
  }

  private getLinkKey(item: WordPressItem): string {
    return `link:${this.getId(item)}`;
  }

  private getTitle(item: WordPressItem): string {
    return plainText(item.title.rendered) || '?';
  }

  private getTitleKey(item: WordPressItem): string {
    return `title:${this.getId(item)}`;
  }

  // Posts without saved content are baselined silently on commit. Links count
  // only when both are known, so a missing one cannot cause a notification.
  private isReused(
    scraperId: string,
    item: WordPressItem,
    contentLinks: ContentLinks | undefined,
  ): boolean {
    if (contentLinks === undefined) return false;

    const title = this.getTitle(item);
    const savedTitle = getSnapshot(scraperId, this.getTitleKey(item));

    if (savedTitle === undefined) return false;
    if (savedTitle !== title) return true;

    const link = contentLinks.byTitle.get(title);
    const savedLink = getSnapshot(scraperId, this.getLinkKey(item)) ?? '';

    return link !== undefined && savedLink !== '' && savedLink !== link;
  }

  private saveContent(
    scraperId: string,
    items: WordPressItem[],
    { byTitle }: ContentLinks,
  ): void {
    const entries = items.flatMap((item) => {
      const title = this.getTitle(item);
      const titleKey = this.getTitleKey(item);
      const linkKey = this.getLinkKey(item);
      // While a link is missing, keep the last one known for the same title.
      const knownLink =
        getSnapshot(scraperId, titleKey) === title
          ? getSnapshot(scraperId, linkKey)
          : undefined;

      return [
        [titleKey, title],
        [linkKey, byTitle.get(title) ?? knownLink ?? ''],
      ] as const;
    });

    setSnapshots(scraperId, Object.fromEntries(entries));
  }
}
