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

const { AnnouncementsStrategy } =
  await import('../src/strategies/AnnouncementsStrategy.js');
const { JobsStrategy } = await import('../src/strategies/JobsStrategy.js');
const { ProjectsStrategy } =
  await import('../src/strategies/ProjectsStrategy.js');

type Strategy = Pick<InstanceType<typeof AnnouncementsStrategy>, 'getChanges'>;

const check = async (strategy: Strategy, texts: string[]) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json(
      texts.map((text, index) => ({
        // An empty text stands for a response without the content.
        content: text === '' ? undefined : { rendered: `<p>${text}</p>` },
        // eslint-disable-next-line camelcase -- WordPress REST API field name
        date_gmt: '2026-10-07T11:27:00',
        id: index,
        link: `https://finki.ukim.mk/announcement/${index}/`,
        title: { rendered: `Оглас ${index}` },
      })),
    ),
  );
  const { commit, posts } = await strategy.getChanges({
    cookie: undefined,
    link: '',
    maxPosts: 20,
    scraperId: 'announcements',
  });
  commit();

  return posts;
};

const countPosts = async (strategy: Strategy, checks: string[][]) => {
  const counts: number[] = [];

  for (const texts of checks) {
    const posts = await check(strategy, texts);
    counts.push(posts.length);
  }

  return counts;
};

const repeat = (texts: string[], count: number): string[][] =>
  Array.from({ length: count }, () => [...texts]);

const createTexts = (day: number): string[] =>
  Array.from({ length: 6 }, (_, index) => `Рок ${day} мај, група ${index}`);

beforeEach(() => {
  snapshots.clear();
  seen.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('edited announcements', () => {
  it('saves known announcements silently the first time', async () => {
    seen.add('wordpress:announcement:0');

    const strategy = new AnnouncementsStrategy();

    await expect(
      countPosts(strategy, [
        ...repeat(['Рок 5 мај'], 6),
        ...repeat(['Рок 6 мај'], 4),
      ]),
    ).resolves.toStrictEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

    const posts = await check(strategy, ['Рок 6 мај']);

    expect(JSON.stringify(posts)).toContain('Рок ~~5~~ **6** мај');
  });

  it('announces an edit once, after it has settled', async () => {
    const strategy = new AnnouncementsStrategy();

    await expect(
      countPosts(strategy, [
        ['Рок 5 мај'],
        ['Рок 6 мај'],
        ...repeat(['Рок 7 мај'], 4),
      ]),
    ).resolves.toStrictEqual([1, 0, 0, 0, 0, 0]);

    const posts = await check(strategy, ['Рок 7 мај']);

    expect(posts).toHaveLength(1);
    expect(JSON.stringify(posts[0]?.component)).toContain(
      'Рок ~~5~~ **7** мај',
    );
    await expect(
      countPosts(strategy, repeat(['Рок 7 мај'], 6)),
    ).resolves.toStrictEqual([0, 0, 0, 0, 0, 0]);
  });

  it('shows the deadline of an edited post', async () => {
    const strategy = new AnnouncementsStrategy();
    const moved = 'Рок за пријавување: 22.10.2026.';
    await countPosts(strategy, [
      ['Рок за пријавување: 15.10.2026.'],
      ...repeat([moved], 4),
    ]);

    const posts = await check(strategy, [moved]);

    expect(JSON.stringify(posts)).toContain(
      String.raw`-# Објавата е изменета\n⏰ Рок: ~~четврток, 15.10.2026~~ → четврток, 22.10.2026 (<t:`,
    );
  });

  it('says nothing about an edit that is undone', async () => {
    await expect(
      countPosts(new AnnouncementsStrategy(), [
        ['Рок 5 мај'],
        ...repeat(['Рок 6 мај'], 4),
        ...repeat(['Рок 5 мај'], 6),
      ]),
    ).resolves.toStrictEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('saves a change to the whole site silently', async () => {
    await expect(
      countPosts(new AnnouncementsStrategy(), [
        createTexts(5),
        ...repeat(createTexts(6), 7),
      ]),
    ).resolves.toStrictEqual([6, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('saves a change to the whole site silently when it arrives in parts', async () => {
    const before = createTexts(5);
    const after = createTexts(6);
    const partial = [...after.slice(0, 3), ...before.slice(3)];

    await expect(
      countPosts(new AnnouncementsStrategy(), [
        before,
        ...repeat(partial, 3),
        ...repeat(after, 8),
      ]),
    ).resolves.toStrictEqual([6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('keeps holding back a change to the whole site when a response lacks a content', async () => {
    const after = createTexts(6);
    const strategy = new AnnouncementsStrategy();

    await expect(
      countPosts(strategy, [
        createTexts(5),
        ...repeat(after, 4),
        ['', ...after.slice(1)],
        ...repeat(after, 3),
        ...repeat([...after.slice(0, 5), 'Рок 7 мај, група 5'], 4),
      ]),
    ).resolves.toStrictEqual([6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

    // The text of the whole site was saved, so only this edit is left.
    const posts = await check(strategy, [
      ...after.slice(0, 5),
      'Рок 7 мај, група 5',
    ]);

    expect(posts).toHaveLength(1);
    expect(JSON.stringify(posts)).toContain('Рок ~~6~~ **7** мај');
  });

  it('ignores responses without the content', async () => {
    const strategy = new AnnouncementsStrategy();

    await expect(
      countPosts(strategy, [
        ['Рок 5 мај'],
        ...repeat([''], 7),
        ...repeat(['Рок 5 мај'], 7),
      ]),
    ).resolves.toStrictEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('announces edits of jobs', async () => {
    await expect(
      countPosts(new JobsStrategy(), [
        ['Рок 5 мај'],
        ...repeat(['Рок 6 мај'], 7),
      ]),
    ).resolves.toStrictEqual([1, 0, 0, 0, 0, 1, 0, 0]);
  });

  it('ignores edits in other collections', async () => {
    await expect(
      countPosts(new ProjectsStrategy(), [
        ['Рок 5 мај'],
        ...repeat(['Рок 6 мај'], 7),
      ]),
    ).resolves.toStrictEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(snapshots.size).toBe(0);
  });
});
