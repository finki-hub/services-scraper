/* eslint-disable camelcase -- PostHog event properties use snake_case */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type * as Analytics from '../src/utils/analytics.js';

const revision = '0123456789abcdef0123456789abcdef01234567';
const service = 'services-scraper';
const runId = 'a32138bd-fd43-4974-a610-6c2673c5e4ae';
const exceptionProperties = {
  phase: 'fetch',
  reason: 'fetch_error',
  runId,
  source: 'announcements',
} as const;
const privateMessage = 'private message';
const errorHeaderWithFrames = /^Error: error\n {4}at /u;
const stackFrameLine = /^ {4}at /u;
const frames = [
  '    at scrape (/app/dist/scraper.js:42:7)',
  '    at async run (/app/dist/index.js:7:3)',
];
const deliveryCounts = {
  attempted: 2,
  confirmedSent: 2,
  failedAttempted: 0,
  notAttempted: 0,
  skipped: 0,
};
const wireCounts = {
  attempted: 2,
  confirmed_sent: 2,
  failed_attempted: 0,
  not_attempted: 0,
  skipped: 0,
};
const capture = vi.fn<(...args: unknown[]) => void>();
const captureException = vi.fn<(...args: unknown[]) => void>();
const shutdown = vi.fn<() => Promise<void>>();
const loggerError = vi.fn<(...args: unknown[]) => void>();
const createClient = vi.fn<(...args: unknown[]) => void>();

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv('POSTHOG_KEY', 'test-key');
  vi.stubEnv('POSTHOG_HOST', 'https://example.test');
  vi.stubEnv('APP_REVISION', revision);
  vi.doMock('posthog-node', () => ({
    PostHog: class PostHog {
      public capture = capture;
      public captureException = captureException;
      public shutdown = shutdown;

      public constructor(...args: unknown[]) {
        createClient(...args);
      }
    },
  }));
  vi.doMock('../src/utils/logger.js', () => ({
    logger: { error: loggerError },
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.doUnmock('posthog-node');
  vi.doUnmock('../src/utils/logger.js');
  vi.resetModules();
});

const emitEvents = (analytics: typeof Analytics): void => {
  const callerProperties = {
    app_revision: 'spoofed',
    runId,
    source: 'announcements',
  };
  analytics.captureNotificationSent({
    ...callerProperties,
    ...deliveryCounts,
    count: 2,
    reason: 'completed',
    source: 'announcements',
    success: true,
  });
  analytics.captureScrapeRun({
    ...callerProperties,
    ...deliveryCounts,
    itemsFound: 5,
    itemsNew: 2,
    ms: 20,
    outcome: 'delivered',
    phase: 'commit',
    reason: 'completed',
    source: 'announcements',
    status: 'success',
  });
};

test('adds the startup revision to every existing event without changing operational properties', async () => {
  const analytics = await import('../src/utils/analytics.js');
  vi.stubEnv('APP_REVISION', 'f'.repeat(40));
  emitEvents(analytics);

  const common = {
    app_revision: revision,
    run_id: runId,
    service,
    source: 'announcements',
  };

  expect(capture.mock.calls).toStrictEqual([
    [
      {
        distinctId: service,
        event: 'notification_sent',
        options: { process_person_profile: false },
        properties: {
          ...common,
          ...wireCounts,
          count: 2,
          reason: 'completed',
          success: true,
        },
      },
    ],
    [
      {
        distinctId: service,
        event: 'scrape_run',
        options: { process_person_profile: false },
        properties: {
          ...common,
          ...wireCounts,
          items_found: 5,
          items_new: 2,
          ms: 20,
          outcome: 'delivered',
          phase: 'commit',
          reason: 'completed',
          status: 'success',
        },
      },
    ],
  ]);
});

test.each([
  undefined,
  '',
  'main',
  revision.slice(0, 7),
  revision.toUpperCase(),
  'g'.repeat(40),
  ` ${revision}`,
  `${revision}\n`,
  `${revision}0`,
])(
  'omits missing or invalid revision %s and strips caller spoofing',
  async (value) => {
    vi.stubEnv('APP_REVISION', value);
    const analytics = await import('../src/utils/analytics.js');
    vi.stubEnv('APP_REVISION', revision);
    emitEvents(analytics);
    for (const [event] of capture.mock.calls) {
      expect(event).not.toHaveProperty('properties.app_revision');
    }
    const error = new Error('synthetic');
    const properties = {
      ...exceptionProperties,
      app_revision: revision,
    };
    analytics.captureException(error, properties);

    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      expect.any(Error),
      {
        distinctId: service,
        options: { process_person_profile: false },
        properties: {
          $exception_fingerprint: 'announcements:error:fetch:fetch_error',
          category: 'error',
          phase: 'fetch',
          reason: 'fetch_error',
          run_id: runId,
          service,
          source: 'announcements',
        },
      },
    );
    expect(captureException.mock.calls[0]?.[0]).not.toBe(error);
    expect(captureException.mock.calls[0]?.[0]).toHaveProperty(
      'stack',
      expect.stringMatching(errorHeaderWithFrames),
    );
    expect(captureException.mock.calls[0]?.[0]).toHaveProperty(
      'message',
      'error',
    );
  },
);

test.each(['f'.repeat(40), undefined])(
  'trusted exception revision wins over caller %s',
  async (value) => {
    const analytics = await import('../src/utils/analytics.js');
    const error = new Error('synthetic');
    const properties = {
      ...exceptionProperties,
      app_revision: value,
    };
    analytics.captureException(error, properties);

    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      expect.any(Error),
      {
        distinctId: service,
        options: { process_person_profile: false },
        properties: {
          $exception_fingerprint: 'announcements:error:fetch:fetch_error',
          app_revision: revision,
          category: 'error',
          phase: 'fetch',
          reason: 'fetch_error',
          run_id: runId,
          service,
          source: 'announcements',
        },
      },
    );
    expect(captureException.mock.calls[0]?.[0]).not.toBe(error);
    expect(captureException.mock.calls[0]?.[0]).toHaveProperty(
      'stack',
      expect.stringMatching(errorHeaderWithFrames),
    );
    expect(captureException.mock.calls[0]?.[0]).toHaveProperty(
      'message',
      'error',
    );
    expect(properties.app_revision).toBe(value);
  },
);

const scrapeRun = (
  overrides: Partial<Analytics.ScrapeRunEvent> = {},
): Analytics.ScrapeRunEvent => ({
  attempted: 0,
  confirmedSent: 0,
  failedAttempted: 0,
  itemsFound: 3,
  itemsNew: 0,
  ms: 100,
  notAttempted: 0,
  outcome: 'empty',
  phase: 'commit',
  reason: 'empty',
  runId,
  skipped: 0,
  source: 'announcements',
  status: 'success',
  ...overrides,
});
const capturedEvents = (name: string): unknown[] =>
  capture.mock.calls
    .map(([event]) => event as { event: string; properties: unknown })
    .filter((event) => event.event === name)
    .map((event) => event.properties);

test('plain empty runs are aggregated into an hourly scrape_summary per source', async () => {
  vi.useFakeTimers();
  const analytics = await import('../src/utils/analytics.js');
  for (const [ms, itemsFound] of [
    [100, 3],
    [200, 7],
    [300, 5],
    [400, 7],
  ] as const) {
    analytics.captureScrapeRun(scrapeRun({ itemsFound, ms }));
  }
  analytics.captureScrapeRun(
    scrapeRun({
      itemsFound: null,
      ms: 5_000,
      outcome: 'failed',
      phase: 'fetch',
      reason: 'fetch_error',
      status: 'error',
    }),
  );
  analytics.captureScrapeRun(scrapeRun({ ms: 50, source: 'events' }));

  expect(capturedEvents('scrape_run')).toStrictEqual([
    expect.objectContaining({ ms: 5_000, outcome: 'failed', status: 'error' }),
  ]);
  expect(capturedEvents('scrape_summary')).toStrictEqual([]);

  vi.advanceTimersByTime(60 * 60_000 - 1);

  expect(capturedEvents('scrape_summary')).toStrictEqual([]);

  vi.advanceTimersByTime(1);

  expect(capturedEvents('scrape_summary')).toStrictEqual([
    {
      app_revision: revision,
      empty_runs: 4,
      items_found_max: 7,
      ms_max: 5_000,
      ms_p50: 300,
      ms_p95: 5_000,
      service,
      source: 'announcements',
      total_runs: 5,
      window_minutes: 60,
    },
    {
      app_revision: revision,
      empty_runs: 1,
      items_found_max: 3,
      ms_max: 50,
      ms_p50: 50,
      ms_p95: 50,
      service,
      source: 'events',
      total_runs: 1,
      window_minutes: 60,
    },
  ]);
  expect(capture.mock.calls.at(-1)?.[0]).toMatchObject({
    distinctId: service,
    options: { process_person_profile: false },
  });

  capture.mockClear();
  vi.advanceTimersByTime(60 * 60_000);

  expect(capture).not.toHaveBeenCalled();
});

test('shutdown flushes pending summaries and stops the hourly timer', async () => {
  vi.useFakeTimers();
  shutdown.mockResolvedValue(undefined);
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureScrapeRun(scrapeRun({ itemsFound: null, ms: 40 }));
  vi.advanceTimersByTime(15 * 60_000);

  await analytics.shutdownAnalytics();

  expect(capturedEvents('scrape_summary')).toStrictEqual([
    expect.objectContaining({
      empty_runs: 1,
      items_found_max: null,
      ms_p50: 40,
      source: 'announcements',
      total_runs: 1,
      window_minutes: 15,
    }),
  ]);
  expect(shutdown).toHaveBeenCalledOnce();
  expect(capture.mock.invocationCallOrder[0]).toBeLessThan(
    shutdown.mock.invocationCallOrder[0] ?? 0,
  );

  capture.mockClear();
  vi.advanceTimersByTime(2 * 60 * 60_000);

  expect(capture).not.toHaveBeenCalled();
});

test('summary sources are capped', async () => {
  vi.useFakeTimers();
  const analytics = await import('../src/utils/analytics.js');
  for (let index = 0; index < 150; index += 1) {
    analytics.captureScrapeRun(scrapeRun({ source: `source-${index}` }));
  }
  vi.advanceTimersByTime(60 * 60_000);

  expect(capturedEvents('scrape_summary')).toHaveLength(100);
  expect(capturedEvents('scrape_run')).toHaveLength(50);
});

test('runs after shutdown are sent as scrape_run', async () => {
  vi.useFakeTimers();
  shutdown.mockResolvedValue(undefined);
  const analytics = await import('../src/utils/analytics.js');
  await analytics.shutdownAnalytics();
  analytics.captureScrapeRun(scrapeRun({ ms: 25 }));
  vi.advanceTimersByTime(2 * 60 * 60_000);

  expect(capturedEvents('scrape_summary')).toStrictEqual([]);
  expect(capturedEvents('scrape_run')).toStrictEqual([
    expect.objectContaining({ ms: 25, outcome: 'empty' }),
  ]);
});

test('a short shutdown window reports at least one minute', async () => {
  vi.useFakeTimers();
  shutdown.mockResolvedValue(undefined);
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureScrapeRun(scrapeRun({ ms: 10 }));
  vi.advanceTimersByTime(20_000);
  await analytics.shutdownAnalytics();

  expect(capturedEvents('scrape_summary')).toStrictEqual([
    expect.objectContaining({ window_minutes: 1 }),
  ]);
});

test('missing key disables all captures and shutdown', async () => {
  vi.stubEnv('POSTHOG_KEY', undefined);
  const analytics = await import('../src/utils/analytics.js');

  expect(() => {
    emitEvents(analytics);
  }).not.toThrow();
  expect(() => {
    analytics.captureException(new Error('synthetic'), exceptionProperties);
  }).not.toThrow();

  await analytics.shutdownAnalytics();

  expect(createClient).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
  expect(captureException).not.toHaveBeenCalled();
  expect(shutdown).not.toHaveBeenCalled();
});

test('SDK capture and shutdown failures remain fail-open', async () => {
  const error = new Error('synthetic SDK failure');
  capture.mockImplementation(() => {
    throw error;
  });
  captureException.mockImplementation(() => {
    throw error;
  });
  shutdown.mockRejectedValue(error);
  const analytics = await import('../src/utils/analytics.js');

  expect(() => {
    emitEvents(analytics);
  }).not.toThrow();
  expect(() => {
    analytics.captureException(error, exceptionProperties);
  }).not.toThrow();
  await expect(analytics.shutdownAnalytics()).resolves.toBeUndefined();
  // notification_sent, scrape_run and the scrape_summary flushed on shutdown.
  expect(capture).toHaveBeenCalledTimes(3);
  expect(captureException).toHaveBeenCalledOnce();
  expect(loggerError).toHaveBeenCalledExactlyOnceWith(
    'Failed to flush PostHog analytics',
  );
});

test('uses normal batching and the configured host', async () => {
  await import('../src/utils/analytics.js');

  expect(createClient).toHaveBeenCalledExactlyOnceWith(
    'test-key',
    expect.objectContaining({
      flushAt: 20,
      flushInterval: 10_000,
      host: 'https://example.test',
    }),
  );
});

test('empty host falls back to the EU ingest host', async () => {
  vi.stubEnv('POSTHOG_HOST', '');
  await import('../src/utils/analytics.js');

  expect(createClient).toHaveBeenCalledExactlyOnceWith(
    'test-key',
    expect.objectContaining({ host: 'https://eu.i.posthog.com' }),
  );
});

test('exception fingerprint falls back to global without a source', async () => {
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureException(new TypeError('synthetic'), {
    phase: 'uncaught_exception',
    reason: 'unexpected_error',
  });

  expect(captureException.mock.calls[0]?.[1]).toMatchObject({
    properties: {
      $exception_fingerprint:
        'global:type_error:uncaught_exception:unexpected_error',
    },
  });
});

const capturedError = (): Error => {
  const [error] = captureException.mock.calls[0] ?? [];
  if (!(error instanceof Error)) {
    throw new TypeError('Expected a captured Error');
  }

  return error;
};

class FetchError extends Error {
  public override name = 'FetchError';
}

test.each([
  ['Error', new Error(privateMessage), 'error'],
  ['TypeError', new TypeError(privateMessage), 'type_error'],
  ['RangeError', new RangeError(privateMessage), 'range_error'],
  ['FetchError', new FetchError(privateMessage), 'error'],
  [
    'FetchError',
    new FetchError(`${privateMessage}\n    at fake (https://private.test:1:1)`),
    'error',
  ],
] as const)(
  'exception keeps %s class and frames without the message',
  async (name, error, category) => {
    error.stack = [`${error.name}: ${error.message}`, ...frames].join('\n');
    const analytics = await import('../src/utils/analytics.js');
    analytics.captureException(error, exceptionProperties);
    const captured = capturedError();

    expect(captured).not.toBe(error);
    expect(captured.name).toBe(name);
    expect(captured.message).toBe(category);
    expect(captured.stack).toBe([`${name}: ${category}`, ...frames].join('\n'));
    expect(captured.cause).toBeUndefined();
    expect(`${captured.stack}\n${captured.message}`).not.toContain('private');
  },
);

test('drops frames when the message changed after the stack was built', async () => {
  const error = new Error(
    'a\n    at secret (token.js:1:1)\n    at x (y.js:1:1)',
  );

  // V8 formats the stack on first access; read it before changing the message.
  expect(error.stack).toContain('secret');

  error.message = 'b';
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureException(error, exceptionProperties);
  const captured = capturedError();

  expect(captured.stack).toBe('Error: error');
  expect(captured.stack).not.toContain('secret');
});

test('exception keeps frames from a real stack', async () => {
  const error = new TypeError(privateMessage);
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureException(error, exceptionProperties);
  const lines = capturedError().stack?.split('\n') ?? [];

  expect(lines[0]).toBe('TypeError: type_error');
  expect(lines.length).toBeGreaterThan(1);

  for (const line of lines.slice(1)) {
    expect(line).toMatch(stackFrameLine);
  }

  expect(capturedError().stack).not.toContain('private');
});

test.each([
  ['a missing stack', undefined],
  ['an empty stack', ''],
  [
    'a header with more lines than the message',
    `Error: private\nmessage\n${frames[0]}`,
  ],
  [
    'a non-frame line after the header',
    `Error: ${privateMessage}\nprivate\n${frames[0]}`,
  ],
])('exception with %s drops all frames', async (_label, stack) => {
  const error = new Error(privateMessage);
  Object.defineProperty(error, 'stack', { value: stack });
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureException(error, exceptionProperties);

  expect(capturedError().stack).toBe('Error: error');
});

test.each([
  ['an unsafe name', 'Fetch Error: private'],
  ['a non-string name', 42],
])('exception with %s reports a generic Error type', async (_label, name) => {
  const error = new Error(privateMessage);
  Object.defineProperty(error, 'name', { value: name });
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureException(error, exceptionProperties);

  expect(capturedError().name).toBe('Error');
  expect(capturedError().stack).toMatch(errorHeaderWithFrames);
});

test('exception with a throwing stack getter is still captured', async () => {
  const error = new Error(privateMessage);
  Object.defineProperty(error, 'stack', {
    get: () => {
      throw new Error('hostile');
    },
  });
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureException(error, exceptionProperties);

  expect(capturedError().stack).toBe('Error: error');
});

test('non-Error exception keeps a categorical header without frames', async () => {
  const analytics = await import('../src/utils/analytics.js');
  analytics.captureException(privateMessage, exceptionProperties);
  const captured = capturedError();

  expect(captured.name).toBe('Error');
  expect(captured.message).toBe('unknown');
  expect(captured.stack).toBe('Error: unknown');
});
