import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const snapshots = vi.hoisted(() => new Map<string, string>());
const seen = vi.hoisted(() => new Set<string>());

vi.mock('../src/utils/cache.js', () => ({
  getLatestLegacySeenAt: () => undefined,
  getSeenPostIds: () => new Set(seen),
  getSnapshot: (_: string, key: string) => snapshots.get(key),
  markPostsSeen: (_: string, ids: string[]) => {
    for (const id of ids) seen.add(id);
  },
  setSnapshot: (_: string, key: string, value: string) => {
    snapshots.set(key, value);
  },
  setSnapshots: vi.fn<() => void>(),
}));
vi.mock('../src/configuration/config.js', () => ({
  getConfigProperty: vi.fn<() => undefined>(),
}));

const { EventsStrategy } = await import('../src/strategies/EventsStrategy.js');

const LINK = 'https://finki.ukim.mk/events/predavanje/';
// Enough checks for an edit to settle.
const SETTLED = 7;
const NEW_DATE_REGEX = /~~15[^~]+2026,~~ \*\*16[^*]+2026,\*\*/u;

type Page = { date?: string; place?: string; status?: number; text?: string };

const run = async (
  strategy: InstanceType<typeof EventsStrategy>,
  {
    date = '15.10.2026',
    place = 'Амфитеатар А1',
    status = 200,
    text = 'Дојдете',
  }: Page,
  count = 1,
): Promise<string[]> => {
  const messages: string[] = [];

  for (let index = 0; index < count; index++) {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        Response.json([
          {
            content: { rendered: `<p>${text}</p>` },
            // eslint-disable-next-line camelcase -- WordPress REST API field name
            date_gmt: '2026-10-07T11:27:00',
            id: 1,
            link: LINK,
            title: { rendered: 'Предавање' },
          },
        ]),
      )
      .mockResolvedValueOnce(
        new Response(
          `<a class="events-page__card" href="${LINK}"><span class="events-page__card-date">${date}</span><span class="home-event-card__location-text">${place}</span></a>`,
          { status },
        ),
      );

    const { commit, posts } = await strategy.getChanges({
      cookie: undefined,
      link: '',
      maxPosts: 20,
      scraperId: 'events',
    });
    commit();
    messages.push(...posts.map(({ component }) => JSON.stringify(component)));
  }

  return messages;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-10-10T10:00:00Z');
  snapshots.clear();
  seen.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('edited events', () => {
  it('announces a new place once', async () => {
    const strategy = new EventsStrategy();

    await expect(run(strategy, {})).resolves.toHaveLength(1);

    const messages = await run(strategy, { place: 'Амфитеатар А2' }, SETTLED);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('Изменет датум или место');
    expect(messages[0]).toContain('Амфитеатар ~~А1~~ **А2**');
  });

  it('announces a new date', async () => {
    const strategy = new EventsStrategy();
    await run(strategy, {});

    await expect(
      run(strategy, { date: '16.10.2026' }, SETTLED),
    ).resolves.toStrictEqual([expect.stringMatching(NEW_DATE_REGEX)]);
  });

  it('announces a changed text', async () => {
    const strategy = new EventsStrategy();
    await run(strategy, {});

    const messages = await run(strategy, { text: 'Дојдете порано' }, SETTLED);

    expect(messages).toStrictEqual([expect.stringContaining('**порано**')]);
    expect(messages[0]).toContain('📅 четврток, 15.10.2026 · 📍 Амфитеатар А1');
  });

  it('says nothing while the date and place are unavailable', async () => {
    const strategy = new EventsStrategy();
    await run(strategy, {});

    await expect(
      run(strategy, { status: 503 }, SETTLED),
    ).resolves.toStrictEqual([]);
    await expect(run(strategy, {}, SETTLED)).resolves.toStrictEqual([]);
  });

  it('says nothing about date and place that were not known before', async () => {
    const strategy = new EventsStrategy();
    await run(strategy, { status: 503 });

    await expect(run(strategy, {}, SETTLED)).resolves.toStrictEqual([]);
  });

  it('says nothing about edits of an event that is over', async () => {
    const strategy = new EventsStrategy();
    await run(strategy, {});
    vi.setSystemTime('2026-10-20T10:00:00Z');

    await expect(
      run(strategy, { text: 'Благодариме за посетата' }, SETTLED),
    ).resolves.toStrictEqual([]);
  });
});
