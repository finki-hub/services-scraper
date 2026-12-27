import type { Cheerio } from 'cheerio';

import * as cheerio from 'cheerio';

import type { CheerioElement as Element } from '../lib/Html.js';
import type { StrategyContext, StrategyResult } from '../lib/Scraper.js';

import {
  getSeenPostIds,
  getSnapshot,
  markPostsSeen,
  setSnapshot,
} from '../utils/cache.js';
import { formatCountdown, formatDay, toLocalDate } from '../utils/calendar.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { MastersStrategy } from './MastersStrategy.js';

const BASELINE_SNAPSHOT_KEY = 'defences-baseline';
const MAX_PAGES = 20;
const THESIS_ID_REGEX = /\/download\/(?<id>\d+)\//u;
const SLOT_REGEX =
  /^(?<day>\d{2})\.(?<month>\d{2})\.(?<year>\d{4}) (?<time>\d{2}:\d{2})(?: · (?<place>.+))?$/u;

const collator = new Intl.Collator('en');

type Defence = {
  $element: Cheerio<Element>;
  // ISO date, which compares as text.
  date: string;
  id: string;
  slot: string;
  sortKey: string;
  thesisId: string;
};

const normalize = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

const getLastPage = ($: cheerio.CheerioAPI, link: string): number => {
  const pages = $('.pagination a[href]')
    .map((_, element) =>
      Number(
        URL.parse($(element).attr('href') ?? '', link)?.searchParams.get(
          'pageNum',
        ),
      ),
    )
    .filter((_, page) => Number.isSafeInteger(page))
    .toArray();

  return Math.min(Math.max(1, ...pages), MAX_PAGES);
};

/**
 * Announces the defences of master's theses when they are scheduled or moved.
 */
export class MasterDefencesStrategy extends MastersStrategy {
  public override async getChanges(
    context: StrategyContext,
  ): Promise<StrategyResult> {
    const { accentColor, maxPosts, scraperId } = context;
    const defences = await this.fetchDefences(context);
    const seenIds = getSeenPostIds(scraperId);
    const isBaseline =
      getSnapshot(scraperId, BASELINE_SNAPSHOT_KEY) === undefined;
    const today = toLocalDate(Date.now());
    const posted = isBaseline
      ? []
      : defences
          .filter(({ date, id }) => date >= today && !seenIds.has(id))
          .toSorted((left, right) =>
            collator.compare(left.sortKey, right.sortKey),
          )
          .slice(0, maxPosts);

    return {
      commit: () => {
        markPostsSeen(
          scraperId,
          (isBaseline ? defences : posted).map(({ id }) => id),
        );

        if (isBaseline) setSnapshot(scraperId, BASELINE_SNAPSHOT_KEY, 'done');
      },
      itemsFound: defences.length,
      posts: posted.map(({ $element, id, slot, thesisId }) => {
        const isMoved = seenIds
          .values()
          .some((seenId) => seenId.startsWith(`${thesisId} `));

        return {
          component: this.createThesis($element, {
            accentColor,
            content: `${isMoved ? 'Нов термин' : 'Одбрана'}: ${slot}`,
            typeLabel: 'Одбрана на магистерски труд',
          }),
          id,
        };
      }),
    };
  }

  private async fetchDefences(context: StrategyContext): Promise<Defence[]> {
    const first = cheerio.load(await this.fetchHtml(context));
    const otherPages = Array.from(
      { length: getLastPage(first, context.link) - 1 },
      async (_, index) => {
        const url = new URL(context.link);
        url.searchParams.set('pageNum', String(index + 2));

        return cheerio.load(
          await this.fetchHtml({ ...context, link: url.href }),
        );
      },
    );
    const pages = [first, ...(await Promise.all(otherPages))];
    const scheduled = pages.flatMap(($) =>
      this.getPostsFromDom($)
        .map((element) => $(element))
        .filter(($element) => this.getSlot($element) !== ''),
    );
    const defences = new Map<string, Defence>();

    for (const $element of scheduled) {
      const slot = this.getSlot($element);
      const { day, month, place, time, year } =
        SLOT_REGEX.exec(slot)?.groups ?? {};
      const thesisId = THESIS_ID_REGEX.exec(
        $element.find('a[href*="/download/"]').first().attr('href') ?? '',
      )?.groups?.['id'];

      if (day === undefined || time === undefined || thesisId === undefined) {
        continue;
      }

      // A corrected title is not a new defence, but a new time or place is.
      const id = `${thesisId} ${slot}`;
      const date = `${year}-${month}-${day}`;
      const countdown = formatCountdown(date, time);

      // A thesis can also move to another page between two requests.
      defences.set(id, {
        $element,
        date,
        id,
        slot: [
          formatDay(date),
          countdown === undefined ? time : `${time} (${countdown})`,
          place,
        ]
          .filter((part) => part !== undefined)
          .join(', '),
        sortKey: `${date} ${time}`,
        thesisId,
      });
    }

    // Nothing readable means that the layout has changed.
    if (scheduled.length > 0 && defences.size === 0) {
      throw new Error(ERROR_MESSAGES.postsNotFound);
    }

    return defences.values().toArray();
  }

  private getSlot($element: Cheerio<Element>): string {
    return normalize(this.getFact($element, 'Презентација').text());
  }
}
