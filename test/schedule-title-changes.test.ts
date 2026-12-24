import { beforeEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({
  seen: new Set<string>(),
  snapshots: new Map<string, string>(),
}));

vi.mock('../src/utils/cache.js', () => ({
  getLatestLegacySeenAt: () => {},
  getSeenPostIds: () => new Set(cache.seen),
  getSnapshot: (_scraperId: string, key: string) => cache.snapshots.get(key),
  markPostsSeen: (_scraperId: string, ids: string[]) => {
    for (const id of ids) cache.seen.add(id);
  },
  setSnapshot: (_scraperId: string, key: string, value: string) => {
    cache.snapshots.set(key, value);
  },
  setSnapshots: (_scraperId: string, values: Record<string, string>) => {
    for (const [key, value] of Object.entries(values)) {
      cache.snapshots.set(key, value);
    }
  },
}));

const POST_ID = 'wordpress:schedule:42';
const OLD_TITLE = 'First exams';
const NEW_TITLE = 'Second exams';

const getScheduleChanges = async (title: string) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json([
      {
        // eslint-disable-next-line camelcase -- WordPress REST API fixture field
        date_gmt: '1970-01-01T00:01:50',
        id: 42,
        link: 'https://finki.ukim.mk/schedule/reused/',
        title: { rendered: title },
      },
    ]),
  );
  const { TimetablesStrategy } =
    await import('../src/strategies/TimetablesStrategy.js');

  return new TimetablesStrategy().getChanges({
    cookie: undefined,
    link: 'ignored',
    maxPosts: 20,
    scraperId: 'schedules',
  });
};

beforeEach(() => {
  vi.restoreAllMocks();
  cache.seen.clear();
  cache.snapshots.clear();
});

describe('reused schedule posts', () => {
  it('silently saves titles of posts seen before titles were tracked', async () => {
    cache.seen.add(POST_ID);

    const result = await getScheduleChanges(OLD_TITLE);
    result.commit();

    expect(result.posts).toStrictEqual([]);
    expect(cache.snapshots.get(`title:${POST_ID}`)).toBe(OLD_TITLE);
  });

  it('announces a renamed post once, retrying until it is committed', async () => {
    const initial = await getScheduleChanges(OLD_TITLE);
    initial.commit();

    const unchanged = await getScheduleChanges(OLD_TITLE);
    const renamed = await getScheduleChanges(NEW_TITLE);
    const retried = await getScheduleChanges(NEW_TITLE);
    retried.commit();
    const afterCommit = await getScheduleChanges(NEW_TITLE);

    expect(initial.posts).toHaveLength(1);
    expect(unchanged.posts).toStrictEqual([]);
    expect(renamed.posts.map(({ id }) => id)).toStrictEqual([POST_ID]);
    expect(JSON.stringify(renamed.posts[0]?.component)).toContain(NEW_TITLE);
    expect(retried.posts).toHaveLength(1);
    expect(afterCommit.posts).toStrictEqual([]);
  });

  it('announces a renamed post published before the migration cutoff', async () => {
    cache.seen.add(POST_ID);
    cache.snapshots.set('wordpress-rest-cutover', '200');
    cache.snapshots.set(`title:${POST_ID}`, OLD_TITLE);

    const result = await getScheduleChanges(NEW_TITLE);

    expect(result.posts).toHaveLength(1);
  });
});
