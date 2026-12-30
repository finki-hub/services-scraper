import { afterEach, describe, expect, it, vi } from 'vitest';

const cacheMocks = vi.hoisted(() => ({
  getLatestLegacySeenAt: vi.fn<(scraperId: string) => number | undefined>(),
  getSeenPostIds: vi.fn<(scraperId: string) => Set<string>>(),
  getSnapshot: vi.fn<(scraperId: string, key: string) => string | undefined>(),
  markPostsSeen:
    vi.fn<(scraperId: string, postIds: Array<null | string>) => void>(),
  setSnapshot: vi.fn<(scraperId: string, key: string, value: string) => void>(),
  setSnapshots:
    vi.fn<(scraperId: string, snapshots: Record<string, string>) => void>(),
}));

vi.mock('../src/utils/cache.js', () => cacheMocks);
vi.mock('../src/configuration/config.js', () => ({
  getConfigProperty: vi.fn<() => undefined>(),
}));

const createApiItem = (overrides: Record<string, unknown> = {}) => ({
  _embedded: {
    'wp:featuredmedia': [
      {
        // eslint-disable-next-line camelcase -- WordPress REST API fixture field
        source_url: 'https://finki.ukim.mk/wp-content/uploads/item.jpg',
      },
    ],
  },
  content: { rendered: '<p>Current <strong>description</strong>.</p>' },
  // eslint-disable-next-line camelcase -- WordPress REST API fixture field
  date_gmt: '1970-01-01T00:01:50',
  id: 42,
  link: 'https://finki.ukim.mk/announcement/current-item/',
  title: { rendered: 'Current &amp; item' },
  ...overrides,
});

const createContent = (name: string) => ({
  rendered: `<p>Text</p><img src="https://finki.ukim.mk/wp-content/uploads/${name}.jpg">`,
});

const createCard = (slug: string, date: string, place: string) =>
  `<a class="events-page__card" href="https://finki.ukim.mk/events/${slug}/"><span class="events-page__card-date">${date}</span><span class="home-event-card__location-text"> ${place} </span></a>`;

afterEach(() => {
  vi.restoreAllMocks();
  cacheMocks.getLatestLegacySeenAt.mockReset();
  cacheMocks.getSeenPostIds.mockReset();
  cacheMocks.getSnapshot.mockReset();
  cacheMocks.markPostsSeen.mockReset();
  cacheMocks.setSnapshot.mockReset();
  cacheMocks.setSnapshots.mockReset();
});

describe('WordPress collection and identity behavior', () => {
  it.each([
    ['announcements', 'announcement'],
    ['jobs', 'jobs-and-internships'],
    ['events', 'event'],
    ['projects', 'project'],
  ])(
    'fetches the %s collection instead of the configured legacy page',
    async (strategyName, collection) => {
      cacheMocks.getSeenPostIds.mockReturnValue(new Set());
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(Response.json([createApiItem()]));
      const { createStrategy } = await import('../src/utils/strategies.js');
      const strategy = createStrategy(strategyName) as {
        getChanges: (context: {
          cookie: undefined;
          link: string;
          maxPosts: number;
          scraperId: string;
        }) => Promise<{
          commit: () => void;
          itemsFound?: number;
          posts: unknown[];
        }>;
      };

      const result = await strategy.getChanges({
        cookie: undefined,
        link: 'https://oldsite.invalid/legacy-listing',
        maxPosts: 5,
        scraperId: strategyName,
      });

      expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(
        'https://oldsite.invalid/legacy-listing',
      );
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        `https://finki.ukim.mk/wp-json/wp/v2/${collection}?per_page=5&offset=0&_embed=1`,
      );
      expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
      expect(result.itemsFound).toBe(1);
      expect(result.posts).toHaveLength(1);

      result.commit();

      expect(cacheMocks.markPostsSeen).toHaveBeenCalledWith(strategyName, [
        `wordpress:${collection}:42`,
      ]);
    },
  );

  it('preserves legacy cache identity while committing the canonical WordPress ID', async () => {
    const legacyId = 'https://finki.ukim.mk/mk/content/current-item';
    cacheMocks.getLatestLegacySeenAt.mockReturnValue(100);
    cacheMocks.getSeenPostIds.mockReturnValue(new Set([legacyId]));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([
        createApiItem({
          // eslint-disable-next-line camelcase -- WordPress REST API fixture field
          date_gmt: '1970-01-01T00:01:30',
        }),
      ]),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'https://oldsite.invalid/legacy-listing',
      maxPosts: 5,
      scraperId: 'jobs',
    });

    expect(result.posts).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledOnce();

    result.commit();

    expect(cacheMocks.markPostsSeen).toHaveBeenCalledWith('jobs', [
      'wordpress:announcement:42',
    ]);
    expect(cacheMocks.setSnapshot).toHaveBeenCalledWith(
      'jobs',
      'wordpress-rest-cutover',
      '100',
    );
  });

  it('continues normally after canonical WordPress IDs are seeded', async () => {
    const canonicalId = 'wordpress:announcement:42';
    cacheMocks.getSeenPostIds.mockReturnValue(
      new Set([canonicalId, 'https://finki.ukim.mk/mk/content/legacy']),
    );
    cacheMocks.getSnapshot.mockImplementation((_, key) =>
      key === 'wordpress-rest-cutover' ? '100' : undefined,
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([
        createApiItem(),
        createApiItem({
          id: 43,
          link: 'https://finki.ukim.mk/announcement/new-item/',
          title: { rendered: 'New item' },
        }),
      ]),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 5,
      scraperId: 'jobs',
    });

    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.id).toBe('wordpress:announcement:43');
  });

  it('delivers a window disjoint from canonical cache IDs', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(
      new Set(['wordpress:announcement:1']),
    );
    cacheMocks.getSnapshot.mockImplementation((_, key) =>
      key === 'wordpress-rest-cutover' ? '100' : undefined,
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([createApiItem({ id: 42 }), createApiItem({ id: 43 })]),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 5,
      scraperId: 'jobs',
    });

    expect(result.posts).toHaveLength(2);
  });
});

describe('WordPress pagination and request errors', () => {
  it('paginates WordPress requests above the collection page limit', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    const firstPage = Array.from({ length: 100 }, (_, index) =>
      createApiItem({
        id: index,
        link: `https://finki.ukim.mk/announcement/item-${index}/`,
      }),
    );
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json(firstPage))
      .mockResolvedValueOnce(
        Response.json([
          createApiItem({
            id: 101,
            link: 'https://finki.ukim.mk/announcement/item-101/',
          }),
        ]),
      );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 101,
      scraperId: 'jobs',
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://finki.ukim.mk/wp-json/wp/v2/announcement?per_page=100&offset=0&_embed=1',
    );
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'https://finki.ukim.mk/wp-json/wp/v2/announcement?per_page=1&offset=100&_embed=1',
    );
    expect(fetchMock.mock.calls[1]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(result.itemsFound).toBe(101);
    expect(new Set(result.posts.map(({ id }) => id)).size).toBe(101);
  });

  it('does not request another page when maxPosts is exactly one full page', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json(
          Array.from({ length: 100 }, (_, index) =>
            createApiItem({ id: index }),
          ),
        ),
      );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 100,
      scraperId: 'jobs',
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.itemsFound).toBe(100);
  });

  it('stops when a full page reaches the reported collection total', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    const page = Array.from({ length: 100 }, (_, index) =>
      createApiItem({ id: index }),
    );
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      // eslint-disable-next-line vitest/prefer-mock-promise-shorthand, vitest/prefer-mock-return-shorthand -- each attempted request needs a fresh response body
      .mockImplementation(() =>
        Promise.resolve(
          Response.json(page, { headers: { 'X-WP-Total': '100' } }),
        ),
      );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 101,
      scraperId: 'jobs',
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.itemsFound).toBe(100);
  });

  it('reports non-success WordPress responses', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 503 }),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    await expect(
      strategy.getChanges({
        cookie: undefined,
        link: 'ignored',
        maxPosts: 5,
        scraperId: 'jobs',
      }),
    ).rejects.toThrow('Bad response code: 503');
  });

  it('reports WordPress network failures', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    await expect(
      strategy.getChanges({
        cookie: undefined,
        link: 'ignored',
        maxPosts: 5,
        scraperId: 'jobs',
      }),
    ).rejects.toThrow('Failed to fetch');
  });

  it('does not commit an empty WordPress collection', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json([]));
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    await expect(
      strategy.getChanges({
        cookie: undefined,
        link: 'ignored',
        maxPosts: 5,
        scraperId: 'jobs',
      }),
    ).rejects.toThrow('Posts not found');
    expect(cacheMocks.markPostsSeen).not.toHaveBeenCalled();
  });
});

describe('WordPress content validation and rendering', () => {
  it('rejects external WordPress post and media URLs', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    for (const item of [
      createApiItem({ link: 'https://evil.example/phishing' }),
      createApiItem({
        _embedded: {
          'wp:featuredmedia': [
            {
              // eslint-disable-next-line camelcase -- WordPress REST API fixture field
              source_url: 'https://evil.example/image.png',
            },
          ],
        },
      }),
    ]) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        Response.json([item]),
      );

      await expect(
        strategy.getChanges({
          cookie: undefined,
          link: 'ignored',
          maxPosts: 5,
          scraperId: 'jobs',
        }),
      ).rejects.toThrow('Expected an HTTPS finki.ukim.mk URL');
    }
  });

  it('neutralizes Discord Markdown breakout payloads', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([
        createApiItem({
          content: {
            rendered:
              '<p>[FINKI Login](https://evil.example/phish) @everyone</p>',
          },
          link: 'https://finki.ukim.mk/) [Login](https://evil.example/phish',
          title: {
            rendered: 'Trusted](https://evil.example/phish)[label',
          },
        }),
      ]),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 5,
      scraperId: 'jobs',
    });
    const serialized = JSON.stringify(result.posts[0]);

    expect(serialized).not.toContain('](https://evil.example');
    expect(serialized).not.toContain('@everyone');
    expect(serialized).toContain(
      '%29%20%5BLogin%5D%28https://evil.example/phish',
    );
  });

  it('renders WordPress HTML as plain Discord text with featured media', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([createApiItem()]),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    const result = await strategy.getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 5,
      scraperId: 'jobs',
    });
    const serialized = JSON.stringify(result.posts[0]);

    expect(serialized).toContain('Current & item');
    expect(serialized).toContain('Current description.');
    expect(serialized).toContain(
      'https://finki.ukim.mk/wp-content/uploads/item.jpg',
    );
  });

  it('shows the pictures in the content, and the thumbnail only when it is another one', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([
        createApiItem({ content: createContent('other'), id: 1 }),
        createApiItem({ content: createContent('item-300x200'), id: 2 }),
      ]),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const { posts } = await new AnnouncementsStrategy().getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 5,
      scraperId: 'jobs',
    });
    const [same, other] = posts.map((post) => JSON.stringify(post));

    expect(other).toContain('uploads/other.jpg');
    expect(other).toContain('"accessory"');
    expect(same).toContain('uploads/item-300x200.jpg');
    expect(same).not.toContain('"accessory"');
  });

  it('posts the text and links of an announcement without the placeholder image', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([
        createApiItem({
          _embedded: {
            'wp:featuredmedia': [
              {
                // eslint-disable-next-line camelcase -- WordPress REST API field name
                source_url:
                  'https://finki.ukim.mk/wp-content/uploads/2025/12/finki-default-featured-image.jpg',
              },
            ],
          },
          content: { rendered: '<p>На <a href="/lista.pdf">линк</a></p>' },
        }),
      ]),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');

    const { posts } = await new AnnouncementsStrategy().getChanges({
      cookie: undefined,
      link: 'ignored',
      maxPosts: 5,
      scraperId: 'announcements',
    });
    const serialized = JSON.stringify(posts[0]);

    expect(serialized).toContain('На линк"');
    expect(serialized).toContain('📄 [lista.pdf]');
    expect(serialized).not.toContain('finki-default-featured-image');
  });

  it('shows the date and place of an event when they are known', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    const page = [
      createCard('a', '15.10.2026', 'Амфитеатар А1'),
      createCard('b', '16.10.2026', ''),
      createCard('c', '01.01.1970', ''),
    ].join('');
    const items = ['a', 'b', 'c', 'd'].map((slug, index) =>
      createApiItem({
        id: index + 1,
        link: `https://finki.ukim.mk/events/${slug}/`,
      }),
    );
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const { EventsStrategy } =
      await import('../src/strategies/EventsStrategy.js');
    const run = async (pageResponse: Response) => {
      fetchMock
        .mockResolvedValueOnce(Response.json(items))
        .mockResolvedValueOnce(pageResponse);
      const { posts } = await new EventsStrategy().getChanges({
        cookie: undefined,
        link: 'ignored',
        maxPosts: 4,
        scraperId: 'events',
      });

      return posts.toReversed().map((post) => JSON.stringify(post));
    };

    const [placed, dated, undated, unlisted] = await run(new Response(page));

    expect(placed).toContain(
      String.raw`\n📅 четврток, 15.10.2026 · 📍 Амфитеатар А1`,
    );
    expect(dated).toContain(String.raw`\n📅 петок, 16.10.2026"`);
    expect(undated).not.toContain('📅');
    expect(unlisted).not.toContain('📅');

    const withoutPage = await run(new Response('', { status: 503 }));

    expect(withoutPage).toHaveLength(4);
    expect(withoutPage.join('')).not.toContain('📅');
  });

  it('rejects malformed WordPress responses instead of treating them as no changes', async () => {
    cacheMocks.getSeenPostIds.mockReturnValue(new Set());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json([{ id: 42 }]),
    );
    const { AnnouncementsStrategy } =
      await import('../src/strategies/AnnouncementsStrategy.js');
    const strategy = new AnnouncementsStrategy();

    await expect(
      strategy.getChanges({
        cookie: undefined,
        link: 'ignored',
        maxPosts: 5,
        scraperId: 'jobs',
      }),
    ).rejects.toThrow('Invalid input');
  });
});
