import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MonStrategy } from '../src/strategies/MonStrategy.js';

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

type Item = [title: string, slug: string, date?: string | undefined];

const LINK = 'https://mon.example.test/mk-MK';
const PAGE_SIZE = 9;
const OLD: Item = ['Конкурс за учебници', 'textbooks', '01/07/2026'];
const OLD_SCHOLARSHIP: Item = ['Стипендии за Јапонија', 'japan', '01/07/2026'];
const OLD_NOTICE: Item = ['Средба со ректори', 'meeting', '01/07/2026'];
const DORMS: Item = [
  'Конкурс за прием на студенти во државните и приватните студентски домови',
  'dorms',
  '15/07/2026',
];
const MEALS: Item = [
  'Јавен повик за субвенциониран студентски оброк',
  'meals',
  '24/08/2026',
];
const SCHOLARSHIPS: Item = [
  'Конкурс за доделување стипендии на редовни студенти',
  'scholarships',
  '06/11/2026',
];

const createCard = ([title, slug, date = '01/12/2026']: Item) => `
  <div>
    <a href="${LINK}/${slug}"><span>Министерство</span></a>
    <div>
      <div>${date}</div>
      <div><a href="${LINK}">Конкурси - МОН</a></div>
      <div><a href="${LINK}/${slug}"><h3> ${title} </h3></a></div>
    </div>
  </div>`;

type Site = {
  body?: string;
  calls?: Item[];
  notices?: Item[];
  scholarships?: Item[];
};

const mockSite = ({
  body = '',
  calls = [OLD],
  notices = [OLD_NOTICE],
  scholarships = [OLD_SCHOLARSHIP],
}: Site) => {
  const lists = new Map([
    ['konkursi-mon', calls],
    ['soopstenija', notices],
    ['stipendii-mon', scholarships],
  ]);

  return vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = new URL(input as string);
    const list = lists.get(url.pathname.split('/').at(-1) ?? '');
    const start = (Number(url.searchParams.get('page')) - 1) * PAGE_SIZE;
    const html =
      list === undefined
        ? `<h1>Наслов</h1><div class="blog-content">${body}</div>`
        : list
            .slice(start, start + PAGE_SIZE)
            .map((item) => createCard(item))
            .join('');

    return Promise.resolve(new Response(html));
  });
};

const run = async (site: Site = {}): Promise<string[]> => {
  mockSite(site);

  const { commit, posts } = await new MonStrategy().getChanges({
    cookie: undefined,
    link: LINK,
    maxPosts: 20,
    scraperId: 'mon',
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

describe('MonStrategy', () => {
  it('announces new calls of both lists once, oldest first', async () => {
    await expect(run()).resolves.toStrictEqual([]);

    const site = {
      calls: [MEALS, DORMS, OLD],
      scholarships: [SCHOLARSHIPS, OLD_SCHOLARSHIP],
    };

    await expect(run(site)).resolves.toStrictEqual([
      expect.stringContaining(`## [${DORMS[0]}](${LINK}/dorms)`),
      expect.stringContaining(`## [${MEALS[0]}](${LINK}/meals)`),
      expect.stringContaining(`## [${SCHOLARSHIPS[0]}](${LINK}/scholarships)`),
    ]);
    await expect(run(site)).resolves.toStrictEqual([]);
  });

  it('does not announce the calls of the first check', async () => {
    await expect(
      run({ calls: [DORMS], scholarships: [SCHOLARSHIPS] }),
    ).resolves.toStrictEqual([]);
    await expect(
      run({ calls: [DORMS], scholarships: [SCHOLARSHIPS] }),
    ).resolves.toStrictEqual([]);
  });

  it.each([
    ['Повторен конкурс за сместување во студентски домови', 1],
    ['Продолжување на рокот за стипендии на редовни студенти Роми', 1],
    ['Стипендии за академски студии од втор циклус во земјата', 1],
    ['Стипендии за академски студии од втор циклус во странство', 0],
    ['Резултати од конкурс за сместување во студентски домови', 0],
    ['Конечна ранг-листа за студентски стипендии', 0],
    ['Листа на прифатени студенти за студентски стипендии', 0],
    ['Листа на примени студенти во студентските домови', 0],
    ['Конкурс за студентски стипендии за странски студенти', 0],
    ['Конкурс за студентски стипендии во странство', 0],
    ['Конкурс за студентски стипендии за странски државјани', 0],
    ['Конкурс за прием на ученици во јавните ученички домови', 0],
    ['Конкурс за 900 стипендии за ученици од средните училишта', 0],
  ])('checks whether "%s" is for students', async (title, count) => {
    await run();

    await expect(run({ calls: [[title, 'new'], OLD] })).resolves.toHaveLength(
      count,
    );
  });

  it.each([
    ['До 5 јануари пријавување за субвенциониран студентски оброк', 1],
    ['Пријавување за субвенциониран студентски оброк од 1 до 5 декември', 1],
    ['Рокот за продолжување на правото на студентска стипендија е до 30', 1],
    ['Дополнителна можност за сместување во студентски домови', 1],
    ['Резултати од конкурс за студентски стипендии', 0],
    ['Реакција на МОН: Нема намалување на студентски стипендии', 0],
    ['Министерот изврши увид во студентскиот дом', 0],
    ['Пуштен во употреба студентски дом', 0],
  ])('checks whether the notice "%s" is a reminder', async (title, count) => {
    await run();

    await expect(
      run({ notices: [[title, 'new'], OLD_NOTICE] }),
    ).resolves.toHaveLength(count);
  });

  it('skips a notice about a call of the same day', async () => {
    await run();

    const title = 'Пријавување за субвенциониран студентски оброк';

    await expect(
      run({
        calls: [MEALS, OLD],
        notices: [
          [title, 'later', '25/08/2026'],
          [title, 'same', MEALS[2]],
          OLD_NOTICE,
        ],
      }),
    ).resolves.toStrictEqual([
      expect.stringContaining('/meals)'),
      expect.stringContaining('/later)'),
    ]);
  });

  it.each([
    [
      '<p>Одлука бр. 1410 од 3.11.2026 година.</p><p>Студентите пополнуваат електронска пријава на https://e-uslugi.mon.gov.mk од 12.10 до <b>20.11</b>.2026 година.</p>',
      '⏰ Рок: петок, 20.11.2026',
    ],
    [
      '<p>Рокот за пријавување на студентите е до 13.11.2026 година. Пријавувањето ќе продолжи, но најдоцна до 30.11.2026 година.</p>',
      '⏰ Рок: петок, 13.11.2026',
    ],
    [
      '<p>Прием. Рокот за пријавување од II година трае до 13.11.2026 година. Рокот за пријавување од I година трае до 20.11.2026 година. Крај.</p>',
      String.raw`"Рокот за пријавување од II година трае до 13.11.2026 година.\nРокот за пријавување од I година трае до 20.11.2026 година."`,
    ],
    [
      '<p>Рокот за пријавување е до 18.12.2026 година.</p><p>Приговор се поднесува на e-uslugi.mon.gov.mk до 21.12.2026 година.</p>',
      '⏰ Рок: петок, 18.12.2026',
    ],
    [
      '<p>Краен рок за аплицирање: 18.12.2026 година.</p><p>Договорите се потпишуваат на e-uslugi.mon.gov.mk до 21.12.2026 година.</p>',
      '⏰ Рок: петок, 18.12.2026',
    ],
    [
      '<p>Студентите поднесуваат пријава на e-uslugi.mon.gov.mk до 18.12.2026 во 12:00 часот.</p>',
      '⏰ Рок: петок, 18.12.2026, 12:00',
    ],
  ])('shows when to apply: %s', async (body, text) => {
    await run();

    const [post] = await run({
      body,
      scholarships: [SCHOLARSHIPS, OLD_SCHOLARSHIP],
    });

    expect(post).toContain(text);
  });

  it('shows no deadline when the portal has several', async () => {
    await run();

    const [post] = await run({
      body: '<p>Прва група, пријава на e-uslugi.mon.gov.mk до 18.12.2026.</p><p>Втора група, пријава на e-uslugi.mon.gov.mk до 21.12.2026.</p>',
      scholarships: [SCHOLARSHIPS, OLD_SCHOLARSHIP],
    });

    expect(post).not.toContain('Рок');
  });

  it('does not repeat a call whose address or title changes', async () => {
    await run({ calls: [DORMS, OLD] });

    await expect(
      run({ calls: [[DORMS[0], 'dorms-2', DORMS[2]], OLD] }),
    ).resolves.toStrictEqual([]);
    await expect(
      run({
        calls: [['Конкурс за студентски домови', 'dorms', DORMS[2]], OLD],
      }),
    ).resolves.toStrictEqual([]);
  });

  it('announces a call that is uploaded twice only once', async () => {
    await run();

    await expect(
      run({ calls: [DORMS, [DORMS[0], 'dorms-2', DORMS[2]], OLD] }),
    ).resolves.toHaveLength(1);
  });

  it('announces a later call with the same title', async () => {
    await run({ calls: [DORMS, OLD] });

    await expect(
      run({ calls: [[DORMS[0], 'dorms-2027', '15/07/2027'], DORMS, OLD] }),
    ).resolves.toHaveLength(1);
  });

  it('finds a call that others push to the next page', async () => {
    await run();

    const others = Array.from({ length: PAGE_SIZE }, (_, index): Item => [
      `Конкурс за училишта ${index}`,
      `school-${index}`,
    ]);

    await expect(run({ calls: [...others, DORMS, OLD] })).resolves.toHaveLength(
      1,
    );
  });

  it('does not announce an old call when a newer one is removed', async () => {
    const others = Array.from({ length: PAGE_SIZE }, (_, index): Item => [
      `Конкурс за училишта ${index}`,
      `school-${index}`,
    ]);
    await run({ calls: [...others, DORMS] });

    await expect(
      run({ calls: [...others.slice(1), DORMS] }),
    ).resolves.toStrictEqual([]);
  });

  it('fails when a list has no calls or is unavailable', async () => {
    await expect(run({ calls: [] })).rejects.toThrow('not found');

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 503 }),
    );

    await expect(
      new MonStrategy().getChanges({
        cookie: undefined,
        link: LINK,
        maxPosts: 20,
        scraperId: 'mon',
      }),
    ).rejects.toThrow('503');
  });
});
