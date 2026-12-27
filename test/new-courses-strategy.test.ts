import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NewCoursesStrategy } from '../src/strategies/NewCoursesStrategy.js';

const cache = vi.hoisted(() => ({
  seen: new Set<string>(),
  snapshots: new Map<string, string>(),
}));

vi.mock('../src/utils/cache.js', () => ({
  getSeenPostIds: () => new Set(cache.seen),
  getSnapshot: (_scraperId: string, key: string) => cache.snapshots.get(key),
  markPostsSeen: (_scraperId: string, ids: string[]) => {
    for (const id of ids) cache.seen.add(id);
  },
  setSnapshot: (_scraperId: string, key: string, value: string) => {
    cache.snapshots.set(key, value);
  },
}));

type Courses = Record<string, string>;

const BASE = 'https://courses.example.test/course';
const SUMMER = '2025-26 Летен';
const WINTER = '2026-27 Зимски';
const NEXT_SUMMER = '2026-27 Летен';
const CATEGORY_IDS: Record<string, number> = {
  '2025-26 Зимски': 40,
  [NEXT_SUMMER]: 43,
  [SUMMER]: 41,
  [WINTER]: 42,
  Информативни: 9,
};
const SITE: Record<string, Courses> = {
  '2025-26 Зимски': { 1: 'Стар курс' },
  [SUMMER]: { 2: 'Бази на податоци' },
  [WINTER]: { 3: 'Веб програмирање' },
  Информативни: { 4: 'Информации' },
};

const createPage = (site: Record<string, Courses>, url: URL): string => {
  const id = Number(url.searchParams.get('categoryid'));
  const pageSize = Number(url.searchParams.get('perpage') ?? 20);

  if (id === 7) {
    return Object.keys(site)
      .slice(0, pageSize)
      .map(
        (name) =>
          `<h3 class="categoryname"><a href="${BASE}/index.php?categoryid=${CATEGORY_IDS[name]}">${name}</a></h3>`,
      )
      .join('');
  }

  const name = Object.keys(site).find((key) => CATEGORY_IDS[key] === id) ?? '';

  return Object.entries(site[name] ?? {})
    .slice(0, pageSize)
    .map(
      ([courseId, courseName]) =>
        `<div class="coursebox" data-courseid="${courseId}"><div class="coursename"><a href="${BASE}/view.php?id=${courseId}">${courseName}</a></div></div>`,
    )
    .join('');
};

const run = async (
  site: Record<string, Courses>,
  status = 200,
): Promise<string[]> => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const response = new Response(createPage(site, url), { status });

    return Promise.resolve(response);
  });
  const { commit, posts } = await new NewCoursesStrategy().getChanges({
    cookie: undefined,
    link: `${BASE}/index.php?categoryid=7`,
    maxPosts: 20,
    scraperId: 'new-courses',
  });
  commit();

  return posts.map(({ component }) => JSON.stringify(component));
};

beforeEach(() => {
  cache.seen.clear();
  cache.snapshots.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NewCoursesStrategy', () => {
  it('records the existing courses silently', async () => {
    await expect(run(SITE)).resolves.toStrictEqual([]);
    await expect(run(SITE)).resolves.toStrictEqual([]);

    expect(cache.seen).toStrictEqual(new Set(['1', '2', '3', '4']));
  });

  it('announces a new course once, and not a renamed one', async () => {
    await run(SITE);
    const site = {
      ...SITE,
      [WINTER]: {
        3: 'Ново име',
        5: 'Веб дизајн [2026-2027]',
        6: 'AutoML-2026/2027/Z',
      },
    };
    const posts = await run(site);

    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(`Нови курсеви: ${WINTER}`);
    expect(posts[0]).toContain(
      `- [Веб дизајн ［2026-2027］](${BASE}/view.php?id=5)`,
    );
    expect(posts[0]).toContain(`- [AutoML](${BASE}/view.php?id=6)`);
    expect(posts[0]).not.toContain('Ново име');

    await expect(run(site)).resolves.toStrictEqual([]);
  });

  it('announces the courses of a new semester, which may start empty', async () => {
    await run(SITE);

    await expect(run({ ...SITE, [NEXT_SUMMER]: {} })).resolves.toStrictEqual(
      [],
    );

    const posts = await run({ ...SITE, [NEXT_SUMMER]: { 6: 'Калкулус' } });

    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(NEXT_SUMMER);
    expect(posts[0]).toContain('Калкулус');
  });

  it('ignores moved courses and older ones that appear later', async () => {
    await run({ ...SITE, [WINTER]: { ...SITE[WINTER], 9: 'Нов курс' } });

    await expect(
      run({ [SUMMER]: { ...SITE[SUMMER], ...SITE[WINTER] } }),
    ).resolves.toStrictEqual([]);
    await expect(
      run({ ...SITE, [NEXT_SUMMER]: { 8: 'Архивиран курс' } }),
    ).resolves.toStrictEqual([]);
  });

  it('announces a course in any category once, even if it is moved', async () => {
    await run(SITE);
    const course = { 5: 'Нови информации' };
    const posts = await run({
      ...SITE,
      Информативни: { ...SITE['Информативни'], ...course },
    });

    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain('Нови курсеви: Информативни');

    await expect(run({ ...SITE, [WINTER]: course })).resolves.toStrictEqual([]);
  });

  it('splits many courses into posts without losing any', async () => {
    await run(SITE);
    const courses = Object.fromEntries(
      Array.from({ length: 150 }, (_, index) => [
        String(1_000 + index),
        `Курс ${index}`,
      ]),
    );
    const posts = await run({ ...SITE, [NEXT_SUMMER]: courses });

    expect(posts.length).toBeGreaterThan(1);
    expect(Math.max(...posts.map((post) => post.length))).toBeLessThan(4_000);

    for (const id of Object.keys(courses)) {
      expect(posts.join('')).toContain(`view.php?id=${id})`);
    }
  });

  it('fails when no courses are found or the page is unavailable', async () => {
    await expect(run({})).rejects.toThrow('Posts not found');
    await expect(run({ [WINTER]: {} })).rejects.toThrow('Posts not found');
    await expect(run(SITE, 503)).rejects.toThrow('Bad response code: 503');

    expect(cache.snapshots.size).toBe(0);
  });
});
