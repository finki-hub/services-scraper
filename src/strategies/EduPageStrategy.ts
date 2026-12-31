import { z } from 'zod';

import type { PostData } from '../lib/Post.js';
import type {
  ScraperStrategy,
  StrategyContext,
  StrategyResult,
} from '../lib/Scraper.js';

import { getSnapshot, setSnapshots } from '../utils/cache.js';
import { TIMETABLES_API_URL } from '../utils/constants.js';
import {
  type ActivatedTimetable,
  createTimetableUpdateComponent,
  diffCards,
  hasCardDiff,
  type ResolvedCard,
  ResolvedCardSchema,
  type TimetableInfo,
} from '../utils/edupage.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';

const CARD_ID_COLLATOR = new Intl.Collator();
const DAY_NAMES = [
  'Понеделник',
  'Вторник',
  'Среда',
  'Четврток',
  'Петок',
  'Сабота',
  'Недела',
];

const ListingTimetableSchema = z.object({
  dateFrom: z.string(),
  hidden: z.boolean(),
  id: z.string(),
  title: z.string(),
});

// The API keeps every timetable it has seen, so an empty listing is a fault.
const ListingResponseSchema = z.array(ListingTimetableSchema).min(1);

const NamedEntitySchema = z.object({ name: z.string() });

const TimetableResponseSchema = z.object({
  cards: z.array(
    z.object({
      classes: z.array(NamedEntitySchema),
      classrooms: z.array(NamedEntitySchema),
      dayIndex: z.number(),
      durationPeriods: z.number(),
      endTime: z.string(),
      id: z.string(),
      startTime: z.string(),
      subject: NamedEntitySchema,
      teachers: z.array(NamedEntitySchema),
      weeks: z.string(),
    }),
  ),
});

const ListingSnapshotSchema = z.object({
  cardsFetchedAt: z.number().optional(),
  defaultNum: z.string(),
  fetchedAt: z.number().optional(),
  ttNums: z.array(z.string()),
});

const ResolvedCardsSnapshotSchema = z.array(ResolvedCardSchema);

type Fetched<T> = {
  // When EduPage gave the data, in epoch milliseconds; missing when the API
  // does not say.
  fetchedAt: number | undefined;
  value: T;
};
type ListingTimetable = z.infer<typeof ListingTimetableSchema>;

type TimetableResponse = z.infer<typeof TimetableResponseSchema>;

const getFetchedAt = (response: Response): number | undefined => {
  const fetchedAt = Number(response.headers.get('X-Timetables-Fetched-At'));

  return fetchedAt > 0 ? fetchedAt : undefined;
};

const isOlder = (
  current: number | undefined,
  previous: number | undefined,
): boolean =>
  current !== undefined && previous !== undefined && current < previous;

const getNames = (entities: Array<{ name: string }>): string[] =>
  entities.map(({ name }) => name);

const toTimetableInfo = ({
  dateFrom,
  id,
  title,
}: ListingTimetable): TimetableInfo => ({ dateFrom, name: title || id });

const toActivatedTimetable = (
  timetable: ListingTimetable | undefined,
  previousTtNums: Set<string>,
): ActivatedTimetable | undefined =>
  timetable && {
    ...toTimetableInfo(timetable),
    isNew: !previousTtNums.has(timetable.id),
  };

const parseListingSnapshot = (
  snapshot: string | undefined,
): undefined | z.infer<typeof ListingSnapshotSchema> => {
  if (snapshot === undefined) {
    return undefined;
  }

  let value: unknown;

  try {
    value = JSON.parse(snapshot);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;

    throw error;
  }

  const parsed = ListingSnapshotSchema.safeParse(value);

  return parsed.success ? parsed.data : undefined;
};

const parseCardsSnapshot = (
  snapshot: string | undefined,
): ResolvedCard[] | undefined => {
  if (snapshot === undefined) {
    return undefined;
  }

  let value: unknown;

  try {
    value = JSON.parse(snapshot);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;

    throw error;
  }

  const parsed = ResolvedCardsSnapshotSchema.safeParse(value);

  return parsed.success ? parsed.data : undefined;
};

// The API answers without lessons only when both EduPage and its archive fail.
const assertNotEmptied = (
  previousCards: ResolvedCard[] | undefined,
  currentCards: ResolvedCard[],
): void => {
  if (currentCards.length === 0 && (previousCards ?? []).length > 0) {
    throw new Error('The active timetable lost all of its lessons');
  }
};

export class EduPageStrategy implements ScraperStrategy {
  public async getChanges(context: StrategyContext): Promise<StrategyResult> {
    const { link, scraperId } = context;
    const { fetchedAt, value: timetables } = await this.fetchListing();
    // EduPage shows the active timetable and hides the others.
    const activeTimetable = timetables.find(({ hidden }) => !hidden);
    const defaultNum = activeTimetable?.id ?? '';
    const previousListingSnapshot = parseListingSnapshot(
      getSnapshot(scraperId, 'listing'),
    );
    const isSameActive = defaultNum === previousListingSnapshot?.defaultNum;
    const timetable =
      defaultNum === '' ? undefined : await this.fetchTimetable(defaultNum);
    const isListingOlder = isOlder(
      fetchedAt,
      previousListingSnapshot?.fetchedAt,
    );

    // The API's caches can serve an older response after a newer one, which
    // would announce a change backwards and then again.
    if (
      isSameActive
        ? isOlder(timetable?.fetchedAt, previousListingSnapshot.cardsFetchedAt)
        : isListingOlder
    ) {
      return { commit: () => {}, posts: [] };
    }

    // An older listing with the same active timetable has nothing new, but the
    // lessons can still have changed.
    const listingSnapshot = isListingOlder
      ? previousListingSnapshot
      : { defaultNum, fetchedAt, ttNums: timetables.map(({ id }) => id) };
    const currentCards =
      timetable === undefined ? [] : this.resolveCards(timetable.value);
    // Versioned because v2 snapshots, read from EduPage itself, end a lesson
    // after its first period and would diff every longer one once; a missing v3
    // snapshot re-baselines silently instead.
    const cardsKey = `cards:v3:${defaultNum}`;
    const previousCards = parseCardsSnapshot(getSnapshot(scraperId, cardsKey));

    if (isSameActive) assertNotEmptied(previousCards, currentCards);

    const commit = () => {
      setSnapshots(scraperId, {
        [cardsKey]: JSON.stringify(currentCards),
        listing: JSON.stringify({
          ...listingSnapshot,
          cardsFetchedAt: timetable?.fetchedAt,
        }),
      });
    };

    if (previousListingSnapshot === undefined) {
      commit();

      return { commit: () => {}, posts: [] };
    }

    const previousTtNums = new Set(previousListingSnapshot.ttNums);
    const activatedTimetable = isSameActive
      ? undefined
      : toActivatedTimetable(activeTimetable, previousTtNums);

    // A newly published timetable that is also active is announced only once.
    const publishedTimetables = timetables
      .filter(
        ({ id }) =>
          !previousTtNums.has(id) &&
          (activatedTimetable === undefined || id !== defaultNum),
      )
      .map(toTimetableInfo);
    // Compare lessons only while the same timetable stays active; after a
    // switch, an older snapshot of it could be months out of date.
    const cardDiff =
      previousCards !== undefined && isSameActive
        ? diffCards(previousCards, currentCards)
        : undefined;

    if (
      activatedTimetable === undefined &&
      publishedTimetables.length === 0 &&
      !hasCardDiff(cardDiff)
    ) {
      return { commit, posts: [] };
    }

    const post: PostData = {
      component: createTimetableUpdateComponent({
        activatedTimetable,
        cardDiff,
        link,
        publishedTimetables,
      }),
      id: `edupage-update:${defaultNum}:${Date.now()}`,
    };

    return { commit, posts: [post] };
  }

  private async fetchListing(): Promise<Fetched<ListingTimetable[]>> {
    const response = await fetchWithTimeout(`${TIMETABLES_API_URL}/timetables`);

    if (!response.ok) {
      throw new HttpError(
        response.status,
        `Timetable listing request failed with status ${response.status}`,
      );
    }

    return {
      fetchedAt: getFetchedAt(response),
      value: ListingResponseSchema.parse(await response.json()),
    };
  }

  private async fetchTimetable(
    id: string,
  ): Promise<Fetched<TimetableResponse>> {
    const response = await fetchWithTimeout(
      `${TIMETABLES_API_URL}/timetables/${encodeURIComponent(id)}`,
    );

    if (!response.ok) {
      throw new HttpError(
        response.status,
        `Timetable request failed with status ${response.status}`,
      );
    }

    return {
      fetchedAt: getFetchedAt(response),
      value: TimetableResponseSchema.parse(await response.json()),
    };
  }

  private resolveCards({ cards }: TimetableResponse): ResolvedCard[] {
    return cards
      .map((card): ResolvedCard => ({
        cardId: card.id,
        classes: getNames(card.classes),
        classrooms: getNames(card.classrooms),
        day: DAY_NAMES[card.dayIndex] ?? '',
        durationPeriods: String(card.durationPeriods),
        period: `${card.startTime} - ${card.endTime}`,
        subject: card.subject.name,
        teachers: getNames(card.teachers),
        weeks: card.weeks,
      }))
      .sort((a, b) => CARD_ID_COLLATOR.compare(a.cardId, b.cardId));
  }
}
