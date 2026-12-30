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

const { JobsStrategy } = await import('../src/strategies/JobsStrategy.js');

const LINK = 'https://finki.ukim.mk/jobs-and-internships/praksa/';
const DEADLINE = '⏰ Рок: петок, 25.12.2026';
// Enough checks for an edit to settle.
const SETTLED = 7;

const OTHER_JOB = {
  content: { rendered: '<p>Друга пракса</p>' },
  // eslint-disable-next-line camelcase -- WordPress REST API field name
  date_gmt: '2026-12-01T10:00:00',
  id: 2,
  link: 'https://finki.ukim.mk/jobs-and-internships/druga/',
  title: { rendered: 'Друга пракса' },
};

type Site = {
  company?: string;
  // On the page that lists the jobs, unless the job is not there yet.
  deadline?: string | undefined;
  isListed?: boolean;
  // Which page of the list has the job. The first one has another job.
  listPage?: number;
  status?: number;
  text?: string;
};

const getPage = (
  url: string,
  {
    company = '',
    deadline = '25.12.2026',
    isListed = true,
    listPage = 1,
    status = 200,
    text = '',
  }: Site,
): Response => {
  if (url.includes('/wp-json/')) {
    return Response.json([
      ...(listPage === 1 ? [] : [OTHER_JOB]),
      {
        content: { rendered: `<p>Дојдете на пракса. ${text}</p>` },
        // eslint-disable-next-line camelcase -- WordPress REST API field name
        date_gmt: '2026-12-14T17:06:00',
        id: 1,
        link: LINK,
        title: { rendered: 'Пракса' },
      },
    ]);
  }

  const end =
    deadline === '' ? '' : `<span>Рок: <strong>${deadline}</strong></span>`;
  const meta = `<span>Објавено: <strong>14.12.2026</strong></span>${end}`;

  if (url === LINK) {
    return new Response(
      `<span class="job-single__company-name">${company}</span><div class="job-single__meta">${meta}</div>`,
    );
  }

  if (!isListed) return new Response('', { status });

  const link = url.endsWith(`?pg=${listPage}`) ? LINK : OTHER_JOB.link;

  return new Response(
    `<article class="job-card"><span class="job-card__company">${company}</span><h2 class="job-card__title"><a href="${link}">Пракса</a></h2><div class="job-card__meta">${meta}</div></article>`,
    { status },
  );
};

const run = async (
  strategy: InstanceType<typeof JobsStrategy>,
  site: Site,
  count = 1,
): Promise<string[]> => {
  const messages: string[] = [];

  vi.spyOn(globalThis, 'fetch').mockImplementation((input) =>
    Promise.resolve(getPage(input as string, site)),
  );

  for (let index = 0; index < count; index++) {
    const { commit, posts } = await strategy.getChanges({
      cookie: undefined,
      link: '',
      maxPosts: 20,
      scraperId: 'jobs',
    });
    commit();
    messages.push(...posts.map(({ component }) => JSON.stringify(component)));
  }

  return messages;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-12-14T17:10:00Z');
  snapshots.clear();
  seen.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('job deadlines', () => {
  it.each<[string, Site]>([
    ['the page that lists the jobs', {}],
    ['the page of a job that is not listed yet', { isListed: false }],
  ])('shows the deadline from %s', async (_, site) => {
    await expect(run(new JobsStrategy(), site)).resolves.toStrictEqual([
      expect.stringContaining(DEADLINE),
    ]);
  });

  it.each<[string, Site]>([
    ['with a deadline', {}],
    ['without a deadline', { deadline: '' }],
    ['that is not listed yet', { isListed: false }],
  ])('shows the company of a job %s', async (_, site) => {
    await expect(
      run(new JobsStrategy(), { ...site, company: 'Компанија' }),
    ).resolves.toStrictEqual([expect.stringContaining('🏢 Компанија')]);
  });

  it('leaves out a company that is in the title', async () => {
    const [message] = await run(new JobsStrategy(), { company: 'ПРАКСА' });

    expect(message).not.toContain('🏢');
  });

  it('says nothing when only the company changes', async () => {
    const strategy = new JobsStrategy();
    await run(strategy, {});

    await expect(
      run(strategy, { company: 'Компанија' }, SETTLED),
    ).resolves.toStrictEqual([]);
  });

  it('shows one deadline when the text has it too', async () => {
    const [message] = await run(new JobsStrategy(), {
      text: 'Рок за пријавување: 24.12.2026.',
    });

    expect(message).toContain(DEADLINE);
    expect(message).not.toContain('⏰ Рок: четврток');
  });

  it.each<[string, Site]>([
    ['is unavailable', { status: 503 }],
    ['has no deadline', { deadline: '' }],
  ])('uses the text when the page %s', async (_, site) => {
    await expect(
      run(new JobsStrategy(), {
        ...site,
        text: 'Рок за пријавување: 24.12.2026.',
      }),
    ).resolves.toStrictEqual([
      expect.stringContaining('⏰ Рок: четврток, 24.12.2026'),
    ]);
  });

  it('says nothing about deadlines that were not known before', async () => {
    const strategy = new JobsStrategy();
    await run(strategy, { status: 503 });

    await expect(run(strategy, {}, SETTLED)).resolves.toStrictEqual([]);
  });

  it('announces a new deadline once', async () => {
    const strategy = new JobsStrategy();
    await run(strategy, {});

    const messages = await run(strategy, { deadline: '30.12.2026' }, SETTLED);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('⏰ Рок: среда, 30.12.2026');
    expect(messages[0]).toContain('Изменет рок');
  });

  it('announces a new deadline of a job on the second page', async () => {
    const strategy = new JobsStrategy();
    // Too old to have its own page read.
    vi.setSystemTime('2026-12-18T10:00:00Z');
    await run(strategy, { listPage: 2 });

    const messages = await run(
      strategy,
      { deadline: '30.12.2026', listPage: 2 },
      SETTLED,
    );

    expect(messages.join('\n')).toContain(`](${LINK}`);
  });

  it('says nothing about edits of a job that has expired', async () => {
    const strategy = new JobsStrategy();
    await run(strategy, {});
    vi.setSystemTime('2026-12-27T10:00:00Z');

    await expect(
      run(strategy, { text: 'Огласот е затворен.' }, SETTLED),
    ).resolves.toStrictEqual([]);
  });
});
