import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErasmusStrategy } from '../src/strategies/ErasmusStrategy.js';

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

type Link = [title: string, file: string];

const LINK = 'https://ukim.example.test/erazmus/';
const OLD: Link = [
  'ЕРАЗМУС+ КОНКУРС ЗА СТУДЕНТСКА МОБИЛНОСТ ЗА ЗИМСКИ СЕМЕСТАР 2025/2026',
  '/old.pdf',
];
// The first letter of the second word is a Latin one, as on the site.
const SUMMER: Link = [
  'ЕРАЗМУС+ KОНКУРС ЗА СТУДЕНТСКИ МОБИЛНОСТИ ЗА ЛЕТНИОТ СЕМЕСТАР 2026/2027 ГОДИНА<br> ',
  '/summer.pdf',
];
const PROGRAMMES: Link = [
  'ЕРАЗМУС+ КОНКУРС ЗА СТУДЕНТСКА МОБИЛНОСТ (BLENDED INTENSIVE PROGRAMMES – BIP)',
  '/bip.pdf',
];
const OTHERS: Link[] = [
  ['ЕРАЗМУС+ КОНКУРС ЗА МОБИЛНОСТ НА НАСТАВЕН КАДАР 2026/2027', '/staff.pdf'],
  ['ERASMUS+ месечен грант за студентска мобилност', '/grant.pdf'],
  ['Student Application Form', '/form.docx'],
];

const run = async (links: Link[], status = 200): Promise<string[]> => {
  const rows = links
    .map(
      ([title, file]) =>
        `<tr><td>1.</td><td><a href="${file}">${title}</a></td></tr>`,
    )
    .join('');

  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(`<div class="entry-content"><table>${rows}</table></div>`, {
      status,
    }),
  );

  const { commit, posts } = await new ErasmusStrategy().getChanges({
    cookie: undefined,
    link: LINK,
    maxPosts: 20,
    scraperId: 'erasmus',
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

describe('ErasmusStrategy', () => {
  it('announces only new calls for students, oldest first', async () => {
    await expect(run([OLD, ...OTHERS])).resolves.toStrictEqual([]);

    const posts = await run([PROGRAMMES, SUMMER, ...OTHERS, OLD]);

    expect(posts).toStrictEqual([
      expect.stringContaining(
        '## [Еразмус+ конкурс за студентски мобилности за летниот семестар 2026/2027 година](https://ukim.example.test/summer.pdf)',
      ),
      expect.stringContaining(
        '## [Еразмус+ конкурс за студентска мобилност (BLENDED INTENSIVE PROGRAMMES – BIP)](https://ukim.example.test/bip.pdf)',
      ),
    ]);
    expect(posts[0]).toContain(
      `Документите за пријавување се на [страницата на УКИМ](${LINK}).`,
    );

    await expect(run([PROGRAMMES, SUMMER, OLD])).resolves.toStrictEqual([]);
  });

  it('does not repeat a call whose document or title changes', async () => {
    await run([OLD]);

    await expect(run([[OLD[0], '/fixed.pdf']])).resolves.toStrictEqual([]);
    await expect(
      run([[`${OLD[0]} ГОДИНА`, '/fixed.pdf']]),
    ).resolves.toStrictEqual([]);
  });

  it('keeps titles that are not in capital letters', async () => {
    await run([OLD]);

    await expect(
      run([['Повик за студенти на УКИМ', '/call.pdf'], OLD]),
    ).resolves.toStrictEqual([
      expect.stringContaining('[Повик за студенти на УКИМ]'),
    ]);
  });

  it('fails when the page has no calls or is unavailable', async () => {
    await expect(run(OTHERS)).rejects.toThrow('not found');
    await expect(run([OLD], 503)).rejects.toThrow('503');
  });
});
