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

const ListingResponseSchema = z.array(ListingTimetableSchema);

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
  defaultNum: z.string(),
  ttNums: z.array(z.string()),
});

const ResolvedCardsSnapshotSchema = z.array(ResolvedCardSchema);

type ListingTimetable = z.infer<typeof ListingTimetableSchema>;
type TimetableResponse = z.infer<typeof TimetableResponseSchema>;

const getNames = (entities: Array<{ name: string }>): string[] =>
  entities.map(({ name }) => name);

const toTimetableInfo = ({
  dateFrom,
  id,
  title,
}: ListingTimetable): TimetableInfo => ({ dateFrom, name: title || id });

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

export class EduPageStrategy implements ScraperStrategy {
  public async getChanges(context: StrategyContext): Promise<StrategyResult> {
    const { link, scraperId } = context;
    const timetables = await this.fetchListing();
    // EduPage shows the active timetable and hides the others.
    const activeTimetable = timetables.find(({ hidden }) => !hidden);
    const currentListingSnapshot = {
      defaultNum: activeTimetable?.id ?? '',
      ttNums: timetables.map(({ id }) => id),
    };
    const previousListingSnapshot = parseListingSnapshot(
      getSnapshot(scraperId, 'listing'),
    );
    const currentCards =
      currentListingSnapshot.defaultNum === ''
        ? []
        : this.resolveCards(
            await this.fetchTimetable(currentListingSnapshot.defaultNum),
          );
    // Versioned because v2 snapshots, read from EduPage itself, end a lesson
    // after its first period and would diff every longer one once; a missing v3
    // snapshot re-baselines silently instead.
    const cardsKey = `cards:v3:${currentListingSnapshot.defaultNum}`;
    const previousCards = parseCardsSnapshot(getSnapshot(scraperId, cardsKey));

    const commit = () => {
      setSnapshots(scraperId, {
        [cardsKey]: JSON.stringify(currentCards),
        listing: JSON.stringify(currentListingSnapshot),
      });
    };

    if (previousListingSnapshot === undefined) {
      commit();

      return { commit: () => {}, posts: [] };
    }

    const { defaultNum } = currentListingSnapshot;
    const previousTtNums = new Set(previousListingSnapshot.ttNums);
    const isSameActive = defaultNum === previousListingSnapshot.defaultNum;
    let activatedTimetable: ActivatedTimetable | undefined;

    if (activeTimetable !== undefined && !isSameActive) {
      activatedTimetable = {
        ...toTimetableInfo(activeTimetable),
        isNew: !previousTtNums.has(defaultNum),
      };
    }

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

  private async fetchListing(): Promise<ListingTimetable[]> {
    const response = await fetchWithTimeout(`${TIMETABLES_API_URL}/timetables`);

    if (!response.ok) {
      throw new HttpError(
        response.status,
        `Timetable listing request failed with status ${response.status}`,
      );
    }

    return ListingResponseSchema.parse(await response.json());
  }

  private async fetchTimetable(id: string): Promise<TimetableResponse> {
    const response = await fetchWithTimeout(
      `${TIMETABLES_API_URL}/timetables/${encodeURIComponent(id)}`,
    );

    if (!response.ok) {
      throw new HttpError(
        response.status,
        `Timetable request failed with status ${response.status}`,
      );
    }

    return TimetableResponseSchema.parse(await response.json());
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
