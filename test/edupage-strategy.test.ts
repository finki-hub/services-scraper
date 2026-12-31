import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EduPageStrategy } from '../src/strategies/EduPageStrategy.js';

const cacheMocks = vi.hoisted(() => ({
  getSnapshot: vi.fn<(scraperId: string, key: string) => string | undefined>(),
  setSnapshot: vi.fn<(scraperId: string, key: string, value: string) => void>(),
  setSnapshots: vi.fn<
    (scraperId: string, snapshots: Record<string, string>) => void
  >((scraperId: string, snapshots: Record<string, string>) => {
    for (const [key, value] of Object.entries(snapshots)) {
      cacheMocks.setSnapshot(scraperId, key, value);
    }
  }),
}));

vi.mock('../src/utils/cache.js', () => cacheMocks);

const LISTING_KEY = 'listing';
const SCRAPER_ID = 'edupage-test';
const BASE_URL = 'https://finki.edupage.org';
type CardOptions = {
  classes?: string[];
  classrooms?: string[];
  teachers?: string[];
  weeks?: string;
};

const makeListingSnapshot = (defaultNum: string, ttNums: string[]): string =>
  JSON.stringify({ defaultNum, ttNums });

const mockSnapshots = (
  listing: string,
  snapshots: Record<string, string> = {},
): void => {
  cacheMocks.getSnapshot.mockImplementation((_scraperId, key) =>
    key === LISTING_KEY ? listing : snapshots[key],
  );
};

const oldCard = (
  cardId: string,
  subject: string,
  options: CardOptions = {},
) => ({
  cardId,
  classes: options.classes ?? [],
  classrooms: options.classrooms ?? [],
  day: 'Понеделник',
  durationPeriods: '1',
  period: '08:00 - 09:00',
  subject,
  teachers: options.teachers ?? [],
  weeks: options.weeks ?? '',
});

const makeCardsSnapshot = (
  cards: Array<ReturnType<typeof oldCard>>,
  fetchedAt?: number,
): string => JSON.stringify({ cards, fetchedAt });

// The saved lessons of the timetable runStrategy answers with.
const LESSONS = makeCardsSnapshot([oldCard('card-1', 'Science')]);

const toEntities = (names: string[] = []) =>
  names.map((name) => ({ id: name, name, short: name }));

const apiCard = (cardId: string, options: CardOptions = {}) => ({
  classes: toEntities(options.classes),
  classrooms: toEntities(options.classrooms),
  dayIndex: 0,
  durationPeriods: 1,
  endTime: '09:00',
  id: cardId,
  startTime: '08:00',
  subject: { id: 'subject-1', name: 'Science', short: 'Science' },
  teachers: toEntities(options.teachers),
  weeks: options.weeks ?? '',
});

type ApiCard = ReturnType<typeof apiCard>;

const expectSingleUpdatePost = (
  result: Awaited<ReturnType<EduPageStrategy['getChanges']>>,
): void => {
  expect(result.posts).toHaveLength(1);

  const componentJson = result.posts[0]?.component.toJSON();

  expect(JSON.stringify(componentJson)).toContain('Промени во распоредот');
  expect(JSON.stringify(componentJson)).toContain(BASE_URL);
};

const listingResponse = (defaultNum: string, ttNums: string[]): Response =>
  Response.json(
    ttNums.map((ttNum) => ({
      dateFrom: '',
      hidden: ttNum !== defaultNum,
      id: ttNum,
      title: `Timetable ${ttNum}`,
      year: 2_026,
    })),
  );

const timetableResponse = (cards: ApiCard[] = [apiCard('card-1')]): Response =>
  Response.json({ cards });

const runStrategy = async (
  defaultNum: string,
  ttNums: string[],
  cards: ApiCard[] = [apiCard('card-1')],
): Promise<Awaited<ReturnType<EduPageStrategy['getChanges']>>> => {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(listingResponse(defaultNum, ttNums));
  if (defaultNum !== '') {
    fetchMock.mockResolvedValueOnce(timetableResponse(cards));
  }
  vi.stubGlobal('fetch', fetchMock);

  return new EduPageStrategy().getChanges({
    cookie: undefined,
    link: BASE_URL,
    maxPosts: 20,
    scraperId: SCRAPER_ID,
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cacheMocks.getSnapshot.mockReset();
  cacheMocks.setSnapshot.mockReset();
  cacheMocks.setSnapshots.mockClear();
});

describe('EduPageStrategy baselines and request errors', () => {
  it('keeps the first listing as a silent baseline', async () => {
    cacheMocks.getSnapshot.mockReturnValue(undefined);

    const result = await runStrategy('29', ['29']);

    expect(result.posts).toStrictEqual([]);
    expect(cacheMocks.setSnapshot).toHaveBeenCalledWith(
      SCRAPER_ID,
      'listing',
      JSON.stringify({ defaultNum: '29', ttNums: ['29'] }),
    );
  });

  it('treats malformed persisted listing JSON as a missing baseline', async () => {
    mockSnapshots('{broken');

    const result = await runStrategy('29', ['29']);

    expect(result.posts).toStrictEqual([]);
    expect(cacheMocks.setSnapshots).toHaveBeenCalledExactlyOnceWith(
      SCRAPER_ID,
      {
        'cards:v3:29': LESSONS,
        listing: makeListingSnapshot('29', ['29']),
      },
    );
  });

  it('treats malformed persisted cards JSON as a missing card baseline', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': '{broken',
    });

    const result = await runStrategy('28', ['28'], [apiCard('card-1')]);

    expect(result.posts).toStrictEqual([]);
    expect(cacheMocks.setSnapshots).not.toHaveBeenCalled();
  });

  it('rejects a non-2xx listing response even when its JSON matches the schema', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          [{ dateFrom: '', hidden: false, id: '29', title: 'Timetable 29' }],
          { status: 503 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new EduPageStrategy().getChanges({
        cookie: undefined,
        link: BASE_URL,
        maxPosts: 20,
        scraperId: SCRAPER_ID,
      }),
    ).rejects.toThrow('Timetable listing request failed with status 503');
    expect(cacheMocks.setSnapshots).not.toHaveBeenCalled();
  });

  it('rejects a non-2xx timetable response before any snapshot commit', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(listingResponse('29', ['29']))
      .mockResolvedValueOnce(Response.json({ cards: [] }, { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new EduPageStrategy().getChanges({
        cookie: undefined,
        link: BASE_URL,
        maxPosts: 20,
        scraperId: SCRAPER_ID,
      }),
    ).rejects.toThrow('Timetable request failed with status 500');
    expect(cacheMocks.setSnapshots).not.toHaveBeenCalled();
  });
});

describe('EduPageStrategy timetable changes', () => {
  it('notifies a new active timetable even when its card baseline is missing', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']));

    const result = await runStrategy('29', ['28', '29']);

    expect(result.posts).toHaveLength(1);

    expectSingleUpdatePost(result);

    expect(cacheMocks.setSnapshots).not.toHaveBeenCalled();
    expect(cacheMocks.setSnapshot).not.toHaveBeenCalled();

    result.commit();

    expect(cacheMocks.setSnapshots).toHaveBeenCalledExactlyOnceWith(
      SCRAPER_ID,
      {
        'cards:v3:29': LESSONS,
        listing: makeListingSnapshot('29', ['28', '29']),
      },
    );
    expect(cacheMocks.setSnapshot).toHaveBeenCalledWith(
      SCRAPER_ID,
      'cards:v3:29',
      LESSONS,
    );
  });

  it('names new and activated timetables with their start dates', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']));
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json([
          {
            dateFrom: '2026-10-04',
            hidden: false,
            id: '29',
            title: 'raspored-zimski-2026-27',
          },
          { dateFrom: '', hidden: true, id: '28', title: '' },
        ]),
      )
      .mockResolvedValueOnce(timetableResponse());
    vi.stubGlobal('fetch', fetchMock);

    const result = await new EduPageStrategy().getChanges({
      cookie: undefined,
      link: BASE_URL,
      maxPosts: 20,
      scraperId: SCRAPER_ID,
    });

    expectSingleUpdatePost(result);

    const content = JSON.stringify(result.posts[0]?.component.toJSON());

    expect(content).toContain(
      '**Нов активен распоред:** raspored-zimski-2026-27 (од 04.10.2026)',
    );
    expect(content).not.toContain('**Нов распоред:**');
  });

  it('announces a switch back to an earlier timetable without diffing its stale lessons', async () => {
    mockSnapshots(makeListingSnapshot('29', ['28', '29']), {
      'cards:v3:28': makeCardsSnapshot([oldCard('card-1', 'Math')]),
      'cards:v3:29': LESSONS,
    });

    const result = await runStrategy('28', ['28', '29'], [apiCard('card-1')]);

    expectSingleUpdatePost(result);

    const content = JSON.stringify(result.posts[0]?.component.toJSON());

    expect(content).toContain('**Активен распоред:** Timetable 28');
    expect(content).not.toContain('Math');
    expect(content).not.toContain('Нови часови');
  });

  it('notifies a newly listed timetable without a card snapshot', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': LESSONS,
    });

    const result = await runStrategy('28', ['28', '29']);

    expect(result.posts).toHaveLength(1);

    expectSingleUpdatePost(result);
  });

  it('does not notify removed timetables alongside a new active timetable', async () => {
    mockSnapshots(makeListingSnapshot('28', ['27', '28']), {
      'cards:v3:28': LESSONS,
    });

    const result = await runStrategy('29', ['29']);

    expect(result.posts).toHaveLength(1);

    expectSingleUpdatePost(result);
  });

  it('notifies activation of an existing timetable without cards and retries before commit', async () => {
    mockSnapshots(makeListingSnapshot('27', ['27', '28']));

    const firstResult = await runStrategy('28', ['27', '28']);
    const retryResult = await runStrategy('28', ['27', '28']);

    expect(firstResult.posts).toHaveLength(1);
    expect(retryResult.posts).toHaveLength(1);

    expectSingleUpdatePost(firstResult);
    expectSingleUpdatePost(retryResult);

    expect(cacheMocks.setSnapshot).not.toHaveBeenCalled();
  });

  it('rejects an empty listing before any snapshot commit', async () => {
    mockSnapshots(makeListingSnapshot('28', ['27', '28']));

    await expect(runStrategy('', [])).rejects.toThrow('Too small');
    expect(cacheMocks.setSnapshots).not.toHaveBeenCalled();
  });

  it('keeps deactivation silent when the active timetable remains listed', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:': makeCardsSnapshot([]),
    });

    const result = await runStrategy('', ['28']);

    expect(result.posts).toStrictEqual([]);
  });

  it('does not repeat a listing change after the returned commit', async () => {
    let listingSnapshot: string | undefined = JSON.stringify({
      defaultNum: '28',
      ttNums: ['28'],
    });
    cacheMocks.getSnapshot.mockImplementation((_scraperId, key) => {
      if (key === LISTING_KEY) return listingSnapshot;

      return key === 'cards:v3:29' ? LESSONS : undefined;
    });
    cacheMocks.setSnapshot.mockImplementation((_scraperId, key, value) => {
      if (key === 'listing') listingSnapshot = value;
    });

    const firstResult = await runStrategy('29', ['28', '29']);

    expect(firstResult.posts).toHaveLength(1);

    expectSingleUpdatePost(firstResult);

    firstResult.commit();
    cacheMocks.setSnapshot.mockClear();

    const secondResult = await runStrategy('29', ['28', '29']);

    expect(secondResult.posts).toStrictEqual([]);
  });

  it('keeps unchanged listing and cards silent', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': LESSONS,
    });

    const result = await runStrategy('28', ['28']);

    expect(result.posts).toStrictEqual([]);
  });
});

describe('EduPageStrategy semantic card changes', () => {
  it('reports added and removed lessons in one detailed update', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': makeCardsSnapshot([
        oldCard('card-1', 'Math'),
        oldCard('card-2', 'History'),
      ]),
    });

    const result = await runStrategy('28', ['28'], [apiCard('card-1')]);

    expect(result.posts).toHaveLength(1);

    expectSingleUpdatePost(result);

    const content = JSON.stringify(result.posts[0]?.component.toJSON());

    expect(content).toContain('Нови часови');
    expect(content).toContain('**Science**');
    expect(content).toContain('Отстранети часови');
    expect(content).toContain('**Math**');
    expect(content).toContain('**History**');
  });

  it('ignores v2 card snapshots and re-baselines silently', async () => {
    cacheMocks.getSnapshot.mockImplementation((_scraperId, key) => {
      if (key === LISTING_KEY) return makeListingSnapshot('28', ['28']);

      return key === 'cards:v2:28'
        ? JSON.stringify([oldCard('card-1', 'Math')])
        : undefined;
    });

    const result = await runStrategy('28', ['28'], [apiCard('card-1')]);

    expect(result.posts).toStrictEqual([]);
  });

  it('stores what a lesson of the timetable API says', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']));

    const result = await runStrategy(
      '28',
      ['28'],
      [
        {
          ...apiCard('card-1', {
            classes: ['Group A'],
            classrooms: ['Room A'],
            teachers: ['Ada'],
            weeks: '1',
          }),
          dayIndex: 2,
          durationPeriods: 2,
          endTime: '10:00',
        },
      ],
    );

    result.commit();

    const saved = cacheMocks.setSnapshots.mock.calls[0]?.[1]['cards:v3:28'];

    expect(saved).toBe(
      makeCardsSnapshot([
        {
          cardId: 'card-1',
          classes: ['Group A'],
          classrooms: ['Room A'],
          day: 'Среда',
          durationPeriods: '2',
          period: '08:00 - 10:00',
          subject: 'Science',
          teachers: ['Ada'],
          weeks: '1',
        },
      ]),
    );
  });

  it('silences ID renumbering, card reordering, and duplicate-preserving semantic matches', async () => {
    const previousCards = [
      oldCard('old-a', 'Science', { weeks: 'week-a' }),
      oldCard('old-b', 'Science', { weeks: 'week-a' }),
      oldCard('old-c', 'Science', { weeks: 'week-b' }),
    ];
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': makeCardsSnapshot(previousCards),
    });

    const result = await runStrategy(
      '28',
      ['28'],
      [
        apiCard('new-c', { weeks: 'week-b' }),
        apiCard('new-b', { weeks: 'week-a' }),
        apiCard('new-a', { weeks: 'week-a' }),
      ],
    );

    expect(result.posts).toStrictEqual([]);

    result.commit();

    expect(cacheMocks.setSnapshots).toHaveBeenCalledExactlyOnceWith(
      SCRAPER_ID,
      {
        'cards:v3:28': makeCardsSnapshot([
          oldCard('new-a', 'Science', { weeks: 'week-a' }),
          oldCard('new-b', 'Science', { weeks: 'week-a' }),
          oldCard('new-c', 'Science', { weeks: 'week-b' }),
        ]),
        listing: makeListingSnapshot('28', ['28']),
      },
    );
  });
});

describe('EduPageStrategy semantic list and aggregate changes', () => {
  it('compares list values deterministically across order and Unicode normalization', async () => {
    const composed = 'é';
    const decomposed = 'e\u{301}';
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': makeCardsSnapshot([
        oldCard('old-card', 'Science', {
          classes: [composed, decomposed],
          classrooms: ['Room A', 'Room B'],
          teachers: ['Ada', 'Grace'],
        }),
      ]),
    });

    const result = await runStrategy(
      '28',
      ['28'],
      [
        apiCard('new-card', {
          classes: [decomposed, composed],
          classrooms: ['Room B', 'Room A'],
          teachers: ['Grace', 'Ada'],
        }),
      ],
    );

    expect(result.posts).toStrictEqual([]);
    expect(cacheMocks.getSnapshot).toHaveBeenCalledWith(
      SCRAPER_ID,
      'cards:v3:28',
    );

    result.commit();

    expect(cacheMocks.setSnapshots).toHaveBeenCalledExactlyOnceWith(
      SCRAPER_ID,
      {
        'cards:v3:28': makeCardsSnapshot([
          oldCard('new-card', 'Science', {
            classes: [decomposed, composed],
            classrooms: ['Room B', 'Room A'],
            teachers: ['Grace', 'Ada'],
          }),
        ]),
        listing: makeListingSnapshot('28', ['28']),
      },
    );
  });

  it('shows a single replaced lesson as a field change', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': makeCardsSnapshot([
        oldCard('old-a', 'Science', { weeks: 'week-a' }),
        oldCard('old-b', 'Science', { weeks: 'week-b' }),
      ]),
    });

    const result = await runStrategy(
      '28',
      ['28'],
      [
        apiCard('new-a', { weeks: 'week-a' }),
        apiCard('new-c', { weeks: 'week-c' }),
      ],
    );

    expect(result.posts).toHaveLength(1);

    expectSingleUpdatePost(result);

    const content = JSON.stringify(result.posts[0]?.component.toJSON());

    expect(content).toContain('Изменети часови');
    expect(content).toContain('Недели: ~~week-b~~ → week-c');
    expect(content).not.toContain('Нови часови');
    expect(content).not.toContain('Отстранети часови');
  });

  it('reports a pure card removal and commits only after delivery', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': makeCardsSnapshot([
        oldCard('old-a', 'Science', { weeks: 'week-a' }),
        oldCard('old-b', 'Math', { weeks: 'week-b' }),
      ]),
    });

    const result = await runStrategy(
      '28',
      ['28'],
      [apiCard('new-a', { weeks: 'week-a' })],
    );

    expect(result.posts).toHaveLength(1);

    const content = JSON.stringify(result.posts[0]?.component.toJSON());

    expect(content).toContain('Отстранети часови');
    expect(content).toContain('**Math**');
    expect(cacheMocks.setSnapshots).not.toHaveBeenCalled();

    result.commit();

    expect(cacheMocks.setSnapshots).toHaveBeenCalledExactlyOnceWith(
      SCRAPER_ID,
      {
        'cards:v3:28': makeCardsSnapshot([
          oldCard('new-a', 'Science', { weeks: 'week-a' }),
        ]),
        listing: makeListingSnapshot('28', ['28']),
      },
    );
  });

  it('combines timetable listing and card changes into a single update', async () => {
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': makeCardsSnapshot([oldCard('card-1', 'Old subject')]),
    });

    const result = await runStrategy(
      '28',
      ['28', '29'],
      [apiCard('card-1', { weeks: 'changed-week' })],
    );

    expect(result.posts).toHaveLength(1);

    expectSingleUpdatePost(result);
  });

  it('emits one bounded summary for a 225-to-224 ID-churn listing', async () => {
    const previousCards = Array.from({ length: 225 }, (_, index) =>
      oldCard(`card-${index}`, 'Science', {
        weeks: index < 216 ? `common-${index}` : `removed-${index}`,
      }),
    );
    const currentCards = Array.from({ length: 224 }, (_, index) => {
      let weeks: string;
      if (index < 143) weeks = `common-${index + 1}`;
      else if (index === 143) weeks = 'common-0';
      else if (index < 216) weeks = `common-${index}`;
      else weeks = `added-${index}`;

      return apiCard(`card-${index}`, { weeks });
    });
    mockSnapshots(makeListingSnapshot('28', ['28']), {
      'cards:v3:28': makeCardsSnapshot(previousCards),
    });

    const result = await runStrategy('28', ['28'], currentCards);

    expect(result.posts).toHaveLength(1);

    expectSingleUpdatePost(result);

    const content = JSON.stringify(result.posts[0]?.component.toJSON());

    expect(content).not.toContain('common-');
    expect(content).toContain('+ уште 2 промени');
  });
});

describe('EduPageStrategy inactive timetable behavior', () => {
  it('skips card data fetching when no timetable is active', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(listingResponse('', ['28']));
    vi.stubGlobal('fetch', fetchMock);
    const strategy = new EduPageStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: BASE_URL,
      maxPosts: 20,
      scraperId: SCRAPER_ID,
    });

    expect(result.posts).toStrictEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(cacheMocks.setSnapshot).toHaveBeenCalledWith(
      SCRAPER_ID,
      'cards:v3:',
      makeCardsSnapshot([]),
    );
  });

  it('silently persists deactivation when the timetable remains listed', async () => {
    cacheMocks.getSnapshot.mockImplementation((_scraperId, key) => {
      if (key === 'listing') {
        return JSON.stringify({ defaultNum: '28', ttNums: ['28'] });
      }

      return key === 'cards:v3:' ? makeCardsSnapshot([]) : undefined;
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(listingResponse('', ['28']));
    vi.stubGlobal('fetch', fetchMock);
    const strategy = new EduPageStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: BASE_URL,
      maxPosts: 20,
      scraperId: SCRAPER_ID,
    });

    expect(result.posts).toStrictEqual([]);
    expect(cacheMocks.setSnapshot).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();

    result.commit();

    expect(cacheMocks.setSnapshot).toHaveBeenCalledWith(
      SCRAPER_ID,
      LISTING_KEY,
      JSON.stringify({ defaultNum: '', ttNums: ['28'] }),
    );
    expect(cacheMocks.setSnapshot).toHaveBeenCalledWith(
      SCRAPER_ID,
      'cards:v3:',
      makeCardsSnapshot([]),
    );
  });
});

const runDated = (
  listing: { active: string; fetchedAt: number; ids: string[] },
  lessons: { cards: ApiCard[]; fetchedAt: number },
) => {
  const listed = listingResponse(listing.active, listing.ids);
  listed.headers.set('X-Timetables-Fetched-At', String(listing.fetchedAt));
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(listed)
      .mockResolvedValueOnce(
        Response.json(
          { cards: lessons.cards },
          {
            headers: { 'X-Timetables-Fetched-At': String(lessons.fetchedAt) },
          },
        ),
      ),
  );

  return new EduPageStrategy().getChanges({
    cookie: undefined,
    link: BASE_URL,
    maxPosts: 20,
    scraperId: SCRAPER_ID,
  });
};

describe('EduPageStrategy out-of-order responses', () => {
  const OLD = 1_000;
  const SAVED = 2_000;
  const NEW = 3_000;
  const savedListing = {
    defaultNum: '28',
    fetchedAt: SAVED,
    ttNums: ['27', '28'],
  };
  const savedCards = makeCardsSnapshot([oldCard('card-1', 'Science')], SAVED);

  beforeEach(() => {
    mockSnapshots(JSON.stringify(savedListing), { 'cards:v3:28': savedCards });
  });

  it('keeps the saved lessons over older ones', async () => {
    const result = await runDated(
      { active: '28', fetchedAt: NEW, ids: ['27', '28'] },
      { cards: [apiCard('card-1', { weeks: 'old' })], fetchedAt: OLD },
    );

    result.commit();

    expect(result.posts).toStrictEqual([]);
    expect(cacheMocks.setSnapshots).toHaveBeenCalledExactlyOnceWith(
      SCRAPER_ID,
      {
        'cards:v3:28': savedCards,
        listing: JSON.stringify({ ...savedListing, fetchedAt: NEW }),
      },
    );
  });

  it('announces a new timetable beside older lessons', async () => {
    const result = await runDated(
      { active: '28', fetchedAt: NEW, ids: ['27', '28', '29'] },
      { cards: [apiCard('card-1', { weeks: 'old' })], fetchedAt: OLD },
    );

    expectSingleUpdatePost(result);

    const content = JSON.stringify(result.posts[0]?.component.toJSON());

    expect(content).toContain('**Нов распоред:** Timetable 29');
    expect(content).not.toContain('Изменети часови');
  });

  it('keeps the saved listing over an older one', async () => {
    const result = await runDated(
      { active: '27', fetchedAt: OLD, ids: ['26', '27'] },
      { cards: [apiCard('card-1')], fetchedAt: NEW },
    );

    result.commit();

    expect(result.posts).toStrictEqual([]);
    expect(fetch).toHaveBeenLastCalledWith(
      'https://timetables-api.finki-hub.com/timetables/28',
      expect.anything(),
    );
    expect(cacheMocks.setSnapshots.mock.calls[0]?.[1]['listing']).toBe(
      JSON.stringify(savedListing),
    );
  });

  it('announces newer lessons beside an older listing', async () => {
    const result = await runDated(
      { active: '28', fetchedAt: OLD, ids: ['28'] },
      { cards: [apiCard('card-1', { weeks: 'new' })], fetchedAt: NEW },
    );

    expectSingleUpdatePost(result);

    expect(JSON.stringify(result.posts[0]?.component.toJSON())).toContain(
      'Изменети часови',
    );
  });

  it('keeps the saved times when the responses have none', async () => {
    const result = await runStrategy('28', ['27', '28']);

    result.commit();

    expect(cacheMocks.setSnapshots).toHaveBeenCalledExactlyOnceWith(
      SCRAPER_ID,
      { 'cards:v3:28': savedCards, listing: JSON.stringify(savedListing) },
    );
  });

  it('rejects an active timetable without lessons before any snapshot commit', async () => {
    await expect(
      runDated(
        { active: '29', fetchedAt: NEW, ids: ['28', '29'] },
        { cards: [], fetchedAt: NEW },
      ),
    ).rejects.toThrow('Too small');
    expect(cacheMocks.setSnapshots).not.toHaveBeenCalled();
  });
});
