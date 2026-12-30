import type { Cheerio, CheerioAPI } from 'cheerio';

import * as cheerio from 'cheerio';
import { type APIContainerComponent, ComponentType } from 'discord.js';
import { afterEach, describe, expect, it, test, vi } from 'vitest';

import type { CheerioElement as Element } from '../src/lib/Html.js';
import type { PostData } from '../src/lib/Post.js';

import sampleConfig from '../config/config.sample.json' with { type: 'json' };

const configModulePath = '../src/configuration/config.js';
const cacheModulePath = '../src/utils/cache.js';

const cacheMocks = {
  getSeenPostIds: vi.fn<(scraperId: string) => Set<string>>(),
  markPostsSeen:
    vi.fn<(scraperId: string, postIds: Array<null | string>) => void>(),
};

const collectStrings = (value: unknown): string[] => {
  if (typeof value === 'string') {
    return [value];
  }

  if (Array.isArray(value)) {
    return value.flatMap(collectStrings);
  }

  return typeof value === 'object' && value !== null
    ? Object.values(value as Record<string, unknown>).flatMap(collectStrings)
    : [];
};

const firstTextDisplayContent = (
  json: APIContainerComponent,
): string | undefined => {
  const first = json.components[0];

  return first?.type === ComponentType.TextDisplay ? first.content : undefined;
};

const loadElement = (html: string, selector: string): Cheerio<Element> => {
  const $: CheerioAPI = cheerio.load(html);

  return $(selector).first() as Cheerio<Element>;
};

afterEach(() => {
  vi.doUnmock(configModulePath);
  vi.doUnmock(cacheModulePath);
  vi.doUnmock('../src/utils/logger.js');
  vi.unstubAllGlobals();
  cacheMocks.getSeenPostIds.mockReset();
  cacheMocks.markPostsSeen.mockReset();
  vi.resetModules();
});

test('skips ID-less authenticated HTML without logging private content or changing checkpoint timing', async () => {
  const privateText = 'PRIVATE-SENTINEL & <authenticated>';
  const encodedText = 'PRIVATE-SENTINEL &amp; &lt;authenticated&gt;';
  const log = vi.fn<(...args: unknown[]) => void>();
  vi.doMock('../src/utils/logger.js', () => ({
    logger: { error: log, info: log },
  }));
  vi.doMock(configModulePath, () => ({ getConfigProperty: () => {} }));
  vi.doMock(cacheModulePath, () => cacheMocks);
  cacheMocks.getSeenPostIds.mockReturnValue(new Set());
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          `<article data-private="${encodedText}"><a href="https://private.example.test/${encodeURIComponent(privateText)}">${encodedText}</a></article><article id="valid-post">Public post</article>`,
          { status: 200 },
        ),
      ),
  );
  const { HtmlStrategy } =
    await import('../src/strategies/base/HtmlStrategy.js');
  class TestStrategy extends HtmlStrategy {
    public postsSelector = 'article';
    public getId(element: Cheerio<Element>): null | string {
      return element.attr('id') ?? null;
    }
    public getPostData(element: Cheerio<Element>): PostData {
      return {
        component: {
          toJSON: () => ({ components: [], type: ComponentType.Container }),
        },
        id: this.getId(element),
      };
    }
  }
  const result = await new TestStrategy().getChanges({
    cookie: 'fake-cookie',
    link: 'https://example.test/posts',
    maxPosts: 10,
    scraperId: 'course',
  });

  expect(result.itemsFound).toBe(2);
  expect(result.posts.map(({ id }) => id)).toStrictEqual(['valid-post']);
  expect(log.mock.calls).toStrictEqual([
    ['[course] Post ID not found; skipping 1 malformed post(s)'],
  ]);

  const logged = JSON.stringify(log.mock.calls);

  expect(logged).not.toContain(privateText);
  expect(logged).not.toContain(encodedText);
  expect(logged).not.toContain(encodeURIComponent(privateText));
  expect(cacheMocks.markPostsSeen).not.toHaveBeenCalled();

  result.commit();

  expect(cacheMocks.markPostsSeen).toHaveBeenCalledExactlyOnceWith('course', [
    null,
    'valid-post',
  ]);
});

describe('PartnersStrategy', () => {
  it('processes all collaborators after historical entries within the sample cap', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const historicalIds = [
      'Historical support',
      ...Array.from(
        { length: 106 },
        (_, index) => `Historical card ${index + 1}`,
      ),
    ];
    const collaboratorNames = [
      'Digit Software',
      'NextHop',
      'Ход Бпо Солутионс',
      ...Array.from({ length: 13 }, (_, index) => `Collaborator ${index + 4}`),
    ];
    const historicalEntries = [
      '<div class="support">Historical support</div>',
      ...historicalIds.slice(1).map((id) => `<div class="card">${id}</div>`),
    ].join('');
    const collaboratorEntries = [
      '<li style="margin-bottom:8px"><a href="http&#58;//digitsoftware.mk">Digit Software</a></li>',
      '<li style="margin-bottom:8px"><a href="http&#58;//nexthop.mk">NextHop</a></li>',
      '<li style="margin-bottom:8px"><span>Ход Бпо Солутионс</span></li>',
      ...collaboratorNames
        .slice(3)
        .map(
          (name) => `<li style="margin-bottom:8px"><span>${name}</span></li>`,
        ),
    ].join('');
    const html = `
      ${historicalEntries}
      <div class="view view-prijateli view-id-prijateli view-display-id-page">
        <h3>Industry Collaborators</h3>
        <div class="view-content"><ul>${collaboratorEntries}</ul></div>
      </div>
    `;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(html, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.doMock(cacheModulePath, () => cacheMocks);
    cacheMocks.getSeenPostIds.mockReturnValue(new Set(historicalIds));

    const { PartnersStrategy } =
      await import('../src/strategies/PartnersStrategy.js');
    const strategy = new PartnersStrategy();
    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'https://partneri.finki.ukim.mk/partners',
      maxPosts: sampleConfig.scrapers.partners.maxPosts,
      scraperId: 'partners-test',
    });

    expect(sampleConfig.scrapers.partners.maxPosts).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(cacheMocks.getSeenPostIds).toHaveBeenCalledWith('partners-test');
    expect(result.itemsFound).toBe(123);
    expect(result.posts).toHaveLength(16);
    expect(new Set(result.posts.map(({ id }) => id))).toStrictEqual(
      new Set(collaboratorNames),
    );

    const postStrings = result.posts
      .flatMap(({ component }) => collectStrings(component.toJSON()))
      .join('\n');

    expect(postStrings).toContain('digitsoftware.mk');
    expect(postStrings).toContain('Ход Бпо Солутионс');
    expect(cacheMocks.markPostsSeen).not.toHaveBeenCalled();

    result.commit();

    expect(cacheMocks.markPostsSeen).toHaveBeenCalledExactlyOnceWith(
      'partners-test',
      [...historicalIds, ...collaboratorNames],
    );
  });

  it('selects linked and text-only partners from the collaborators view', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { PartnersStrategy } =
      await import('../src/strategies/PartnersStrategy.js');
    const strategy = new PartnersStrategy();
    const $ = cheerio.load(`
      <div class="view view-prijateli view-id-prijateli view-display-id-page">
        <h3>Industry Collaborators</h3>
        <div class="view-content">
          <ul>
            <li style="margin-bottom:8px"><a href="http&#58;//digitsoftware.mk">Digit Software</a></li>
            <li style="margin-bottom:8px"><a href="http&#58;//nexthop.mk">NextHop</a></li>
            <li style="margin-bottom:8px"><span>Ход Бпо Солутионс</span></li>
          </ul>
        </div>
      </div>
      <div class="unrelated-list"><ul><li>Unrelated item</li></ul></div>
    `);
    const $partners = $(strategy.postsSelector);

    expect($partners).toHaveLength(3);
    expect(
      $partners.map((_, element) => $(element).text().trim()).toArray(),
    ).toStrictEqual(['Digit Software', 'NextHop', 'Ход Бпо Солутионс']);

    const linkedPartner = $partners.eq(0) as Cheerio<Element>;
    const textOnlyPartner = $partners.eq(2) as Cheerio<Element>;
    const linkedPost = strategy.getPostData(linkedPartner);
    const textOnlyPost = strategy.getPostData(textOnlyPartner);

    expect(strategy.getId(linkedPartner)).toBe('Digit Software');
    expect(strategy.getId(textOnlyPartner)).toBe('Ход Бпо Солутионс');
    expect(linkedPost.id).toBe('Digit Software');
    expect(linkedPartner.find('a').attr('href')).toBeDefined();
    expect(collectStrings(linkedPost.component.toJSON()).join('\n')).toContain(
      'digitsoftware.mk',
    );
    expect(
      collectStrings(textOnlyPost.component.toJSON()).join('\n'),
    ).not.toContain('http://');
    expect($(strategy.postsSelector).text()).not.toContain(
      'Industry Collaborators',
    );
    expect($(strategy.postsSelector).text()).not.toContain('Unrelated item');
  });

  it('cleans partner labels and whitespace from text-only partner IDs', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { PartnersStrategy } =
      await import('../src/strategies/PartnersStrategy.js');
    const strategy = new PartnersStrategy();

    const $element = loadElement(
      '<div class="card"> Gold partner \n\t Example   Company </div>',
      'div',
    );

    expect(strategy.getId($element)).toBe('Example Company');
  });

  it('shows the tier of a partner apart from its name', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { PartnersStrategy } =
      await import('../src/strategies/PartnersStrategy.js');
    const $element = loadElement(
      '<div class="card"><a href="https://a.mk">Златен партнер Пример_1</a></div>',
      'div',
    );
    const post = new PartnersStrategy().getPostData($element);
    const strings = collectStrings(post.component.toJSON()).join('\n');

    expect(post.id).toBe('Златен партнер Пример_1');
    expect(strings).toContain('[Примерˍ1](https://a.mk)');
    expect(strings).toContain('Нов златен партнер на ФИНКИ');
  });

  it('normalizes A1 partner links to a stable ID and display name', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { PartnersStrategy } =
      await import('../src/strategies/PartnersStrategy.js');
    const strategy = new PartnersStrategy();

    const $element = loadElement(
      '<div class="support"><a href="https://a1.mk/company">Gold partner Telekom</a></div>',
      'div',
    );
    const post = strategy.getPostData($element);
    const strings = collectStrings(post.component.toJSON()).join('\n');

    expect(post.id).toBe('A1');
    expect(strings).toContain('A1');
    expect(strings).toContain('https://a1.mk/company');
    expect(strings).toContain('Нов партнер на ФИНКИ');
  });
});

describe('ActivitiesStrategy', () => {
  it('extracts activity ID, type, description, and link', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { ActivitiesStrategy } =
      await import('../src/strategies/ActivitiesStrategy.js');
    const strategy = new ActivitiesStrategy();
    const $element = loadElement(
      `
        <li class="activity item forum" data-id="42">
          <div class="activity-item" data-activityname="Forum updates"></div>
          <div class="activityname"><a href="https://courses.test/forum">Forum link</a></div>
          <div class="activity-altcontent">Read the forum before class.</div>
        </li>
      `,
      'li',
    );
    const post = strategy.getPostData($element);
    const strings = collectStrings(post.component.toJSON()).join('\n');

    expect(strategy.getId($element)).toBe('42');
    expect(post.id).toBe('42');
    expect(strings).toContain('Forum updates');
    expect(strings).toContain('https://courses.test/forum');
    expect(strings).toContain('Тип:');
    expect(strings).toContain('Форум');
    expect(strings).toContain('Read the forum before class.');
  });

  it('reports activities added below maxPosts without announcing existing ones', async () => {
    const seen = new Set<string>();
    const snapshots = new Map<string, string>();
    vi.doMock(configModulePath, () => ({ getConfigProperty: () => {} }));
    vi.doMock(cacheModulePath, () => ({
      getSeenPostIds: () => new Set(seen),
      getSnapshot: (_id: string, key: string) => snapshots.get(key),
      markPostsSeen: (_id: string, ids: Array<null | string>) => {
        for (const id of ids) if (id !== null) seen.add(id);
      },
      setSnapshot: (_id: string, key: string, value: string) => {
        snapshots.set(key, value);
      },
    }));

    const { ActivitiesStrategy } =
      await import('../src/strategies/ActivitiesStrategy.js');
    const scrape = async (count: number) => {
      const html = Array.from(
        { length: count },
        (_, id) => `<li class="activity" data-id="${id}"></li>`,
      ).join('');
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>().mockResolvedValue(new Response(html)),
      );
      const result = await new ActivitiesStrategy().getChanges({
        cookie: undefined,
        link: 'https://courses.test/course',
        maxPosts: 2,
        scraperId: 'course',
      });
      result.commit();

      return result.posts.map(({ id }) => id);
    };

    // An existing cache from before the whole page was checked.
    seen.add('0').add('1');

    await expect(scrape(5)).resolves.toStrictEqual([]);
    await expect(scrape(8)).resolves.toStrictEqual(['5', '6']);
    await expect(scrape(8)).resolves.toStrictEqual(['7']);
    await expect(scrape(8)).resolves.toStrictEqual([]);
  });

  it('escapes mentions and Markdown in scraped text', async () => {
    vi.doMock(configModulePath, () => ({ getConfigProperty: () => {} }));

    const { ActivitiesStrategy } =
      await import('../src/strategies/ActivitiesStrategy.js');
    const post = new ActivitiesStrategy().getPostData(
      loadElement(
        '<li class="activity"><div class="activity-item" data-activityname="@everyone **x**"></div></li>',
        'li',
      ),
    );
    const strings = collectStrings(post.component.toJSON()).join('\n');

    expect(strings).not.toContain('@everyone');
    expect(strings).not.toContain('**x**');
  });

  it('builds cookie request init only when a cookie exists', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { ActivitiesStrategy } =
      await import('../src/strategies/ActivitiesStrategy.js');
    const strategy = new ActivitiesStrategy();
    const missingCookie: string | undefined = undefined;

    expect(strategy.getRequestInit(missingCookie)).toBeUndefined();
    expect(strategy.getRequestInit('MoodleSession=abc')).toStrictEqual({
      credentials: 'include',
      headers: {
        Cookie: 'MoodleSession=abc',
      },
    });
  });
});

const PEOPLE_REGEX = /^\*\*Ментор:\*\* Mentor Name\n\*\*Член 1:/mu;

describe('CourseStrategy', () => {
  it('uses fallbacks when optional author link, image, and content are missing', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { CourseStrategy } =
      await import('../src/strategies/CourseStrategy.js');
    const strategy = new CourseStrategy();
    const $element = loadElement(
      `
        <article>
          <a title="Permanent link to this post" href="/forum/post/1"></a>
          <div class="mb-3"><a>Teacher Name</a></div>
          <h4><a>Ignored</a><a>Lecture announcement</a></h4>
          <div class="post-content-container"></div>
        </article>
      `,
      'article',
    );
    const post = strategy.getPostData($element);
    const strings = collectStrings(post.component.toJSON()).join('\n');

    expect(strategy.getId($element)).toBe('/forum/post/1');
    expect(post.id).toBe('/forum/post/1');
    expect(strings).toContain('Teacher Name');
    expect(strings).toContain('Lecture announcement');
    expect(strings).toContain('/forum/post/1');
    expect(strings).not.toContain('Нема опис.');
  });

  it('keeps the lines and links of a post', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { CourseStrategy } =
      await import('../src/strategies/CourseStrategy.js');
    const post = new CourseStrategy().getPostData(
      loadElement(
        '<article><img title="Picture of Teacher" src="https://courses.finki.ukim.mk/f1.png"><h4><a>Лекција</a></h4><div class="post-content-container"><p>Прв ред</p><p>Тука е <a href="https://courses.finki.ukim.mk/pluginfile.php/1/lista.pdf">листата</a>.</p></div></article>',
        'article',
      ),
    );
    const strings = collectStrings(post.component.toJSON()).join('\n');

    expect(strings).toContain(
      'Прв ред\nТука е [листата](https://courses.finki.ukim.mk/pluginfile.php/1/lista.pdf).',
    );
  });

  it('shows the deadline and files of a post', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { CourseStrategy } =
      await import('../src/strategies/CourseStrategy.js');
    const post = new CourseStrategy().getPostData(
      loadElement(
        '<article><h4><a>Анкета</a></h4><time datetime="2026-12-14T10:34:09+01:00">Monday</time><div><div class="post-content-container"><p>Пополнете ја анкетата најдоцна до 18.12.2026.</p></div><div><a href="https://courses.finki.ukim.mk/pluginfile.php/1/mod_forum/attachment/2/lista%20(1).pdf?forcedownload=1"><img src="/pdf"> Листа (1).pdf </a></div><img src="https://courses.finki.ukim.mk/pluginfile.php/1/mod_forum/attachment/2/p.png"></div></article>',
        'article',
      ),
    );
    const strings = collectStrings(post.component.toJSON()).join('\n');

    expect(strings).toContain('### Анкета\n⏰ Рок: петок, 18.12.2026');
    expect(strings).toContain(
      '📄 [Листа (1).pdf](https://courses.finki.ukim.mk/pluginfile.php/1/mod_forum/attachment/2/lista%20%281%29.pdf?forcedownload=1)\n📄 [Слика](https://courses.finki.ukim.mk/pluginfile.php/1/mod_forum/attachment/2/p.png)',
    );
  });

  it.each([
    { hasImage: true, src: 'https://courses.finki.ukim.mk/f1.png' },
    {
      hasImage: true,
      src: 'https://courses.finki.ukim.mk/pluginfile.php/149/user/icon/classic/f1?rev=1',
    },
    {
      hasImage: false,
      src: 'https://courses.finki.ukim.mk/theme/image.php/classic/core/1791540335/u/f1',
    },
    { hasImage: false, src: '/f1.png' },
    { hasImage: false, src: '' },
    { hasImage: false, src: 'data:image/png;base64,AA' },
  ])(
    'shows the author image only for their own picture with a full link: "$src"',
    async ({ hasImage, src }) => {
      vi.doMock(configModulePath, () => ({
        getConfigProperty: () => {},
      }));

      const { CourseStrategy } =
        await import('../src/strategies/CourseStrategy.js');
      const post = new CourseStrategy().getPostData(
        loadElement(
          `<article><img title="Picture of Teacher" src="${src}"><h4><a>Lecture</a></h4></article>`,
          'article',
        ),
      );
      const json = JSON.stringify(post.component.toJSON());

      expect(json).toContain('Lecture');
      expect(json.includes('"accessory"')).toBe(hasImage);
    },
  );
});

describe('TimetablesStrategy', () => {
  it('uses the WordPress schedule collection without content previews', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { TimetablesStrategy } =
      await import('../src/strategies/TimetablesStrategy.js');
    const strategy = new TimetablesStrategy();

    expect(strategy.collection).toBe('schedule');
    // eslint-disable-next-line vitest/prefer-to-be-falsy -- assert the exact public option value
    expect(strategy.includeContent).toBe(false);
  });
});

describe('WordPress content strategies', () => {
  it.each([
    {
      collection: 'jobs-and-internships',
      exportName: 'JobsStrategy',
      modulePath: '../src/strategies/JobsStrategy.js',
      name: 'jobs',
    },
    {
      collection: 'event',
      exportName: 'EventsStrategy',
      modulePath: '../src/strategies/EventsStrategy.js',
      name: 'events',
    },
    {
      collection: 'project',
      exportName: 'ProjectsStrategy',
      modulePath: '../src/strategies/ProjectsStrategy.js',
      name: 'projects',
    },
  ])(
    'maps $name to its WordPress collection and legacy selector',
    async ({ collection, exportName, modulePath }) => {
      vi.doMock(configModulePath, () => ({
        getConfigProperty: () => {},
      }));

      const strategyModule = (await import(modulePath)) as Record<
        string,
        new () => {
          collection: string;
        }
      >;
      const StrategyClass = strategyModule[exportName];

      if (StrategyClass === undefined) {
        throw new Error(`Missing strategy export: ${exportName}`);
      }

      const strategy = new StrategyClass();

      expect(strategy.collection).toBe(collection);
    },
  );
});

describe('DiplomasStrategy and MastersStrategy', () => {
  it('reads only the newest diplomas of a long list', async () => {
    vi.doMock(configModulePath, () => ({ getConfigProperty: () => {} }));
    vi.doMock(cacheModulePath, () => cacheMocks);
    cacheMocks.getSeenPostIds.mockReturnValue(new Set(['Тема 3']));

    const cancel = vi.fn<() => void>();
    let index = 0;
    const body = new ReadableStream<Uint8Array>({
      cancel,
      pull: (controller) => {
        controller.enqueue(
          new TextEncoder().encode(
            `<div class="panel"><div class="panel-heading">Тема ${index}</div><div class="panel-body">${'x'.repeat(4_000)}</div></div>`,
          ),
        );
        index += 1;
      },
    });

    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response(body)),
    );

    const { DiplomasStrategy } =
      await import('../src/strategies/DiplomasStrategy.js');
    const { itemsFound, posts } = await new DiplomasStrategy().getChanges({
      cookie: undefined,
      link: 'https://example.com',
      maxPosts: 20,
      scraperId: 'diplomas',
    });

    expect(cancel).toHaveBeenCalledOnce();
    expect(index).toBeLessThan(600);
    expect(itemsFound).toBe(20);
    expect(posts.map(({ id }) => id).slice(-3)).toStrictEqual([
      'Тема 2',
      'Тема 1',
      'Тема 0',
    ]);
  });

  it('parses diploma row data and normalizes heading ID whitespace', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { DiplomasStrategy } =
      await import('../src/strategies/DiplomasStrategy.js');
    const strategy = new DiplomasStrategy();
    const rows = [
      '123/2020 - Jane Doe',
      'Mentor Name',
      'Member One',
      'Member Two',
      '',
      '',
      '',
      'Diploma abstract',
    ]
      .map((value) => `<tr><td>Label</td><td>${value}</td></tr>`)
      .join('');
    const $element = loadElement(
      `<div class="panel"><div class="panel-heading"> Diploma \n Topic </div><div class="panel-body"><table>${rows}</table></div></div>`,
      'div.panel',
    );
    const post = strategy.getPostData($element, 0x2a_93_d1);
    const json = post.component.toJSON() as APIContainerComponent;
    const strings = collectStrings(json).join('\n');

    expect(post.id).toBe('Diploma Topic');
    expect(json.accent_color).toBe(0x2a_93_d1);
    expect(firstTextDisplayContent(json)).toBe(
      '-# Дипломски труд\n**123/2020 - Jane Doe**',
    );
    expect(strings).toContain('Diploma Topic');
    expect(strings).toContain('Diploma abstract');
    expect(strings).toMatch(PEOPLE_REGEX);
  });

  it('parses a thesis card and falls back when content is missing', async () => {
    vi.doMock(configModulePath, () => ({
      getConfigProperty: () => {},
    }));

    const { MastersStrategy } =
      await import('../src/strategies/MastersStrategy.js');
    const strategy = new MastersStrategy();
    const facts = [
      ['Студент', '<span>456021</span> · <span>Doe John</span>'],
      ['Ментор', 'Mentor Name'],
      ['Претседател', 'President Name'],
      ['Член', 'Member Name'],
      ['Статус', '24. Done.'],
    ]
      .map(([term, value]) => `<dt>${term}</dt><dd>${value}</dd>`)
      .join('');
    const card = (body: string) =>
      `<article class="card thesis-card"><div class="card-header"><h2 class="h5"> Master \n Topic </h2></div><div class="card-body"><dl class="row facts">${facts}</dl>${body}</div></article>`;
    const $element = loadElement(card(''), 'article');
    const post = strategy.getPostData($element);
    const json = post.component.toJSON() as APIContainerComponent;
    const strings = collectStrings(json).join('\n');

    expect(post.id).toBe('Master Topic');
    expect(json.accent_color).toBeUndefined();
    expect(firstTextDisplayContent(json)).toBe(
      '-# Магистерски труд\n**456021 - Doe John**',
    );

    const withoutIndex = strategy.getPostData(
      loadElement(
        '<article><dl class="facts"><dt>Студент</dt><dd> Doe \n John </dd></dl></article>',
        'article',
      ),
    );

    expect(
      firstTextDisplayContent(
        withoutIndex.component.toJSON() as APIContainerComponent,
      ),
    ).toBe('-# Магистерски труд\n**Doe John**');

    const coloredPost = strategy.getPostData($element, 0x31_31_83);
    const coloredJson = coloredPost.component.toJSON() as APIContainerComponent;

    expect(coloredJson.accent_color).toBe(0x31_31_83);
    expect(strings).toContain('Master Topic');
    expect(strings).not.toContain('Нема опис.');
    expect(strings).toContain('Претседател:');
    expect(strings).toContain('President Name');
    expect(strings).toContain('Член:');
    expect(strings).toContain('Member Name');

    const described = strategy.getPostData(
      loadElement(card('<p class="mb-3"> Thesis abstract </p>'), 'article'),
    );

    expect(collectStrings(described.component.toJSON())).toContain(
      'Thesis abstract',
    );
  });
});
