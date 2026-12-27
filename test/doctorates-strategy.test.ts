import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DoctoratesStrategy } from '../src/strategies/DoctoratesStrategy.js';

const cache = vi.hoisted(() => ({ seen: new Set<string>() }));

vi.mock('../src/utils/cache.js', () => ({
  getSeenPostIds: () => new Set(cache.seen),
  markPostsSeen: (_scraperId: string, ids: string[]) => {
    for (const id of ids) cache.seen.add(id);
  },
}));

const LINK = 'https://example.test/doctoral-studies/';

const createNotice = ({
  candidate = 'кандидатот м-р <span>Петар Петров</span>',
  date = '11.01.2027',
  place = 'малиот Амфитеатар на ФИНКИ',
  time = '12:00',
  title = 'Случајно ресетирање: механизам',
} = {}): string => `
  <table><tbody><tr><td>
    <div align="center"><b>С О О П Ш Т Е Н И Е<br /></b></div>
    <p><span>На <strong>${date} година</strong> (<span>понеделник</span>), со
    почеток во ${time} часот во ${place}, ${candidate} ќе го брани докторскиот
    труд со наслов: „<strong><a href="/files/thesis.pdf">${title}</a></strong>“
    под менторство на проф. д-р&nbsp;Ана Анева.</span></p>
    <p>Скопје, 24.12.2026 година</td>
  </tr></tbody></table><p>&nbsp;</p>`;

const createPage = (content: string): string => `
  <table><tr><td>Друга табела</td></tr></table>
  <section data-tab-slug="javni-odbrani-na-doktorski-disertacii" hidden>
    ${content}
  </section>`;

const createOtherPage = (date: string): string =>
  createPage(
    `<table><tr><td>Факултетот објавува дека на ден ${date} во 14:00 часот, во
    Амфитеатарот, ќе се одржи јавна одбрана. Скопје, 1.12.2026 година</td></tr></table>`,
  );

const run = async (
  html: string,
  { maxPosts = 20, status = 200 } = {},
): Promise<string[]> => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(html, { status }),
  );
  const { commit, posts } = await new DoctoratesStrategy().getChanges({
    cookie: undefined,
    link: LINK,
    maxPosts,
    scraperId: 'doctorates',
  });
  commit();

  return posts.map(({ component }) => JSON.stringify(component));
};

beforeEach(() => {
  cache.seen.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-26T12:00:00Z');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('DoctoratesStrategy', () => {
  it('announces a defence once, with its details', async () => {
    const page = createPage(createNotice());
    const posts = await run(page);

    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain('**м-р Петар Петров**');
    expect(posts[0]).toContain(
      '### [Случајно ресетирање: механизам](https://example.test/files/thesis.pdf)',
    );
    expect(posts[0]).toContain(
      'Одбрана: понеделник, 11.01.2027, 12:00 (<t:1799665200:R>), малиот Амфитеатар на ФИНКИ',
    );
    expect(posts[0]).toContain('**Ментор:** проф. д-р Ана Анева"');

    await expect(run(page)).resolves.toStrictEqual([]);
  });

  it('skips past defences and posts the newest notice last', async () => {
    const posts = await run(
      createPage(
        [
          createNotice({ date: '13.01.2027', title: 'Втора' }),
          createNotice({ date: '26.12.2026', title: 'Прва' }),
          createNotice({ date: '25.12.2026', title: 'Мината' }),
        ].join(''),
      ),
    );

    expect(posts).toHaveLength(2);
    expect(posts[0]).toContain('Прва');
    expect(posts[1]).toContain('Втора');
  });

  it('leaves posts over the limit for the next check', async () => {
    const page = createPage(
      createNotice({ date: '13.01.2027' }) + createNotice(),
    );

    await expect(run(page, { maxPosts: 1 })).resolves.toHaveLength(1);
    await expect(run(page, { maxPosts: 1 })).resolves.toHaveLength(1);
    await expect(run(page, { maxPosts: 1 })).resolves.toHaveLength(0);
  });

  it('announces a new date, time or place, but not a corrected text', async () => {
    await run(createPage(createNotice()));

    await expect(
      run(
        createPage(
          createNotice({
            candidate: 'кандидатката м-р Петра Петрова',
            place: 'малиот амфитеатар на ФИНКИ',
            title: 'Поправен наслов',
          }),
        ),
      ),
    ).resolves.toStrictEqual([]);

    await expect(
      run(createPage(createNotice({ date: '12.01.2027' }))),
    ).resolves.toHaveLength(1);
    await expect(
      run(createPage(createNotice({ time: '14:00' }))),
    ).resolves.toHaveLength(1);
    await expect(
      run(createPage(createNotice({ place: 'просторија 315' }))),
    ).resolves.toHaveLength(1);
  });

  it('posts the original text of a notice worded differently', async () => {
    const posts = await run(
      createPage(
        '<table><tr><td>Одбраната на <a href="/files/thesis.pdf">м-р Петар Петров</a> се одложува.</td></tr></table>',
      ),
    );

    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain('Одбраната на м-р Петар Петров се одложува.');
    expect(posts[0]).toContain(`[Соопштение](${LINK})`);
  });

  it('recognizes a past defence in a notice worded differently', async () => {
    await expect(run(createOtherPage('25.12.2026'))).resolves.toStrictEqual([]);
    await expect(run(createOtherPage('10.01.2027'))).resolves.toHaveLength(1);
  });

  it('posts a repeated notice once', async () => {
    await expect(
      run(createPage(createNotice() + createNotice())),
    ).resolves.toHaveLength(1);
  });

  it('links the PDF safely, and the page when there is none', async () => {
    const [post] = await run(
      createPage(
        createNotice({
          place: '<a href="#">амфитеатарот</a>',
        }).replace('/files/thesis.pdf', '/files/thesis (1).pdf?download=1'),
      ),
    );

    expect(post).toContain(
      '(https://example.test/files/thesis%20%281%29.pdf?download=1)',
    );

    const [postWithoutPdf] = await run(
      createPage(createNotice().replace('/files/thesis.pdf', 'mailto:a@b.c')),
    );

    expect(postWithoutPdf).toContain(`механизам](${LINK})`);
  });

  it('reads paragraphs without spaces between them, and spaced dates', async () => {
    const [post] = await run(
      createPage(
        createNotice({ date: '11. 01. 2027' }).replaceAll(/>\s+</gu, '><'),
      ),
    );

    expect(post).toContain('Одбрана: понеделник, 11.01.2027, 12:00');
    expect(post).toContain('**Ментор:** проф. д-р Ана Анева"');
  });

  it('treats 9.00 and 09:00 as the same time', async () => {
    await run(createPage(createNotice({ time: '9.00' })));

    await expect(
      run(createPage(createNotice({ time: '09:00' }))),
    ).resolves.toStrictEqual([]);
  });

  it('accepts an empty list but not a changed layout', async () => {
    await expect(run(createPage('<p>&nbsp;</p>'))).resolves.toStrictEqual([]);
    await expect(run(createPage('<p>Соопштение</p>'))).rejects.toThrow(
      'Posts not found',
    );
    await expect(run('<p>Соопштение</p>')).rejects.toThrow('Posts not found');
  });

  it('reports a bad response', async () => {
    await expect(run('', { status: 503 })).rejects.toThrow(
      'Bad response code: 503',
    );
  });
});
