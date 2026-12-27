import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MasterDefencesStrategy } from '../src/strategies/MasterDefencesStrategy.js';

const cache = vi.hoisted(() => ({
  seen: new Set<string>(),
  snapshots: new Map<string, string>(),
}));

vi.mock('../src/configuration/config.js', () => ({
  getConfigProperty: vi.fn<() => undefined>(),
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

const LINK = 'https://example.test/list-master-thesis?status=THESIS_SCHEDULING';
const FIRST = '28.12.2026 10:00 · Innolab';

const createThesis = (index: string, slot: string, title = 'Труд'): string => `
  <article class="thesis-card">
    <div class="card-header"><h2>${title} ${index}</h2></div>
    <div class="card-body">
      <dl class="facts">
        <dt>Студент</dt><dd> Петар Петров </dd>
        <dt>Ментор</dt><dd>Ана Анева</dd>
        <dt>Претседател</dt><dd>Иво Ивов</dd>
        <dt>Член</dt><dd>Ема Емова</dd>
        <dt>Статус</dt><dd>22. Менторот ја закажува одбраната</dd>
        ${slot === '' ? '' : `<dt>Презентација</dt><dd><span>${slot.replace(' ·', '</span> <span>·')}</span></dd>`}
      </dl>
      <p>Опис</p><a href="/master-thesis/download/${index}/text">Преземи текст</a>
    </div>
  </article>`;

const run = async (
  pages: string[][],
  { maxPosts = 20, status = 200 } = {},
): Promise<string[]> => {
  const navigation = `<ul class="pagination">${pages
    .map(
      (_, index) =>
        `<li><a href="/list-master-thesis?status=THESIS_SCHEDULING&pageNum=${index + 1}">${index + 1}</a></li>`,
    )
    .join('')}</ul>`;

  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const page = Number(url.searchParams.get('pageNum') ?? 1);

    expect(url.searchParams.get('status')).toBe('THESIS_SCHEDULING');

    return Promise.resolve(
      new Response(`${(pages[page - 1] ?? []).join('')}${navigation}`, {
        status,
      }),
    );
  });
  const { commit, posts } = await new MasterDefencesStrategy().getChanges({
    cookie: 'session',
    link: LINK,
    maxPosts,
    scraperId: 'master-defences',
  });
  commit();

  return posts.map(({ component }) => JSON.stringify(component));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-26T12:00:00Z');
  cache.seen.clear();
  cache.snapshots.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('MasterDefencesStrategy', () => {
  it('records the scheduled defences silently on the first run', async () => {
    const pages = [[createThesis('1', FIRST)], [createThesis('2', FIRST)]];

    await expect(run(pages)).resolves.toStrictEqual([]);
    await expect(run(pages)).resolves.toStrictEqual([]);

    expect(cache.seen.size).toBe(2);
  });

  it('announces a new defence on any page once', async () => {
    await run([[createThesis('1', FIRST)]]);
    const pages = [
      [createThesis('1', FIRST), createThesis('3', '')],
      [createThesis('2', '29.12.2026 12:00 · Амфитеатар ФИНКИ (А1)')],
    ];
    const posts = await run(pages);

    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain('Одбрана на магистерски труд');
    expect(posts[0]).toContain('**Петар Петров**');
    expect(posts[0]).toContain(
      'Одбрана: вторник, 29.12.2026, 12:00 (<t:1798542000:R>), Амфитеатар ФИНКИ (А1)',
    );
    expect(posts[0]).toContain('Ана Анева');

    await expect(run(pages)).resolves.toStrictEqual([]);
  });

  it('announces a moved defence, but not a corrected title', async () => {
    await run([[createThesis('1', FIRST), createThesis('11', FIRST)]]);

    await expect(
      run([[createThesis('1', FIRST, 'Поправен')]]),
    ).resolves.toStrictEqual([]);

    const posts = await run([[createThesis('1', '30.12.2026 09:00')]]);

    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(
      'Нов термин: среда, 30.12.2026, 09:00 (<t:1798617600:R>)"',
    );
  });

  it('does not announce past defences', async () => {
    await run([[createThesis('1', FIRST)]]);

    await expect(
      run([[createThesis('2', '25.12.2026 10:00 · Innolab')]]),
    ).resolves.toStrictEqual([]);
    await expect(
      run([[createThesis('3', '26.12.2026 18:00 · Innolab')]]),
    ).resolves.toHaveLength(1);
  });

  it('posts the soonest first and keeps the rest for the next run', async () => {
    await run([[createThesis('1', FIRST)]]);
    const page = [
      createThesis('2', '05.01.2027 10:00 · Innolab'),
      createThesis('3', '29.12.2026 15:00 · Innolab'),
      createThesis('4', '29.12.2026 10:00 · Innolab'),
    ];
    const first = await run([page], { maxPosts: 1 });
    const second = await run([page], { maxPosts: 2 });

    expect(first.join('')).toContain('29.12.2026, 10:00');
    expect(second[0]).toContain('29.12.2026, 15:00');
    expect(second[1]).toContain('05.01.2027');
  });

  it('fails when the page is unavailable or has changed', async () => {
    await expect(run([[]])).rejects.toThrow('Posts not found');
    await expect(run([[createThesis('1', 'наскоро')]])).rejects.toThrow(
      'Posts not found',
    );
    await expect(
      run([[createThesis('1', FIRST)]], { status: 503 }),
    ).rejects.toThrow('Bad response code: 503');

    expect(cache.snapshots.size).toBe(0);
  });
});
