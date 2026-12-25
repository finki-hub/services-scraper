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
const OLD_LINK = 'https://files.example/first.xlsx';
const NEW_LINK = 'https://files.example/second.xlsx';
const NOTICE_BOARD_URL = 'https://finki.ukim.mk/announcements/';

const createBoard = (title: string, link: string) => `
  <a class="schedule-card" href="${link}">
    <span class="schedule-card__heading"> ${title} </span>
    <span class="schedule-card__cta-text">Open</span>
  </a>`;

const UNRELATED_BOARD = createBoard('Live map', 'https://map.example/');

const getScheduleChanges = async (
  title: string,
  board = UNRELATED_BOARD,
  boardStatus = 200,
) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) =>
    Promise.resolve(
      input === NOTICE_BOARD_URL
        ? new Response(board, { status: boardStatus })
        : Response.json([
            {
              // eslint-disable-next-line camelcase -- WordPress REST API fixture field
              date_gmt: '1970-01-01T00:01:50',
              id: 42,
              link: 'https://finki.ukim.mk/schedule/reused/',
              title: { rendered: title },
            },
          ]),
    ),
  );
  const { TimetablesStrategy } =
    await import('../src/strategies/TimetablesStrategy.js');
  const result = await new TimetablesStrategy().getChanges({
    cookie: undefined,
    link: 'ignored',
    maxPosts: 20,
    scraperId: 'schedules',
  });

  return { ...result, text: JSON.stringify(result.posts) };
};

beforeEach(() => {
  vi.restoreAllMocks();
  cache.seen.clear();
  cache.snapshots.clear();
});

describe('reused schedule posts', () => {
  it('silently saves content of posts seen before it was tracked', async () => {
    cache.seen.add(POST_ID);

    const result = await getScheduleChanges(
      OLD_TITLE,
      createBoard(OLD_TITLE, OLD_LINK),
    );
    result.commit();

    expect(result.posts).toStrictEqual([]);
    expect(cache.snapshots.get(`title:${POST_ID}`)).toBe(OLD_TITLE);
    expect(cache.snapshots.get(`link:${POST_ID}`)).toBe(OLD_LINK);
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
    expect(renamed.text).toContain(NEW_TITLE);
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

describe('schedule links', () => {
  it('links to the schedule from the notice board', async () => {
    const result = await getScheduleChanges(
      'First &amp; second',
      createBoard('First &amp; second', `${NEW_LINK}?q=a%20b&amp;id=(1)`),
    );

    expect(result.text).toContain(`${NEW_LINK}?q=a%20b&id=%281%29`);
    expect(result.text).not.toContain('/schedule/reused/');
    expect(fetch).toHaveBeenCalledWith(
      'https://finki.ukim.mk/wp-json/wp/v2/schedule?per_page=20&offset=0&_embed=1',
      expect.anything(),
    );
  });

  it.each([
    ['no card matches', createBoard(OLD_TITLE, OLD_LINK)],
    ['the link is blank', createBoard(NEW_TITLE, ' ')],
    ['the link is a placeholder', createBoard(NEW_TITLE, '#')],
    [
      'the link is unsafe',
      createBoard(NEW_TITLE, 'ftp://files.example/second'),
    ],
  ])('links to the notice board when %s', async (_reason, board) => {
    const result = await getScheduleChanges(NEW_TITLE, board);

    expect(result.text).toContain(`(${NOTICE_BOARD_URL})`);
  });

  it('announces a replaced file under the same title', async () => {
    const initial = await getScheduleChanges(
      OLD_TITLE,
      createBoard(OLD_TITLE, OLD_LINK),
    );
    initial.commit();
    const replaced = await getScheduleChanges(
      OLD_TITLE,
      createBoard(OLD_TITLE, NEW_LINK),
    );

    expect(replaced.posts).toHaveLength(1);
    expect(replaced.text).toContain(NEW_LINK);
  });

  it('ignores a changed SharePoint correlation ID', async () => {
    const file = 'https://files.sharepoint.com/schedule';
    const initial = await getScheduleChanges(
      OLD_TITLE,
      createBoard(OLD_TITLE, `${file}?CID=1`),
    );
    initial.commit();
    const relinked = await getScheduleChanges(
      OLD_TITLE,
      createBoard(OLD_TITLE, `${file}?CID=2`),
    );

    expect(relinked.posts).toStrictEqual([]);
  });

  it.each([
    ['missing', UNRELATED_BOARD],
    ['a placeholder', createBoard(OLD_TITLE, '#')],
  ])(
    'stays silent while a link is %s and when it returns',
    async (_state, unlinkedBoard) => {
      const board = createBoard(OLD_TITLE, OLD_LINK);
      const initial = await getScheduleChanges(OLD_TITLE, board);
      initial.commit();
      const missing = await getScheduleChanges(OLD_TITLE, unlinkedBoard);
      missing.commit();
      const returned = await getScheduleChanges(OLD_TITLE, board);

      expect(missing.posts).toStrictEqual([]);
      expect(returned.posts).toStrictEqual([]);
      expect(cache.snapshots.get(`link:${POST_ID}`)).toBe(OLD_LINK);
    },
  );

  it('does not repeat a renamed post when its link appears later', async () => {
    cache.seen.add(POST_ID);
    cache.snapshots.set(`title:${POST_ID}`, OLD_TITLE);
    cache.snapshots.set(`link:${POST_ID}`, OLD_LINK);

    const renamed = await getScheduleChanges(NEW_TITLE);
    renamed.commit();
    const linked = await getScheduleChanges(
      NEW_TITLE,
      createBoard(NEW_TITLE, NEW_LINK),
    );

    expect(renamed.posts).toHaveLength(1);
    expect(linked.posts).toStrictEqual([]);
  });

  it.each([
    ['has no cards', '<main></main>'],
    ['has cards without headings', '<a class="schedule-card" href="/x">X</a>'],
  ])('fails the run when the notice board %s', async (_reason, board) => {
    await expect(getScheduleChanges(OLD_TITLE, board)).rejects.toThrow(
      'Posts not found',
    );
  });

  it('fails the run when the notice board is unavailable', async () => {
    await expect(getScheduleChanges(OLD_TITLE, '', 503)).rejects.toThrow('503');
  });
});
