/* eslint-disable camelcase -- PostHog wire properties use snake_case. */
import { setTimeout } from 'node:timers/promises';
import { type EventOptions, PostHog } from 'posthog-node';

import { logger } from './logger.js';
import { type ErrorCategory, errorCategory } from './safe-error.js';

const SERVICE_NAME = 'services-scraper';
const EVENT_OPTIONS: EventOptions = { process_person_profile: false };

const POSTHOG_KEY = process.env['POSTHOG_KEY'] ?? '';
// eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- An empty host must also fall back.
const POSTHOG_HOST = process.env['POSTHOG_HOST'] || 'https://eu.i.posthog.com';
const revision = process.env['APP_REVISION'] ?? '';
const revisionPattern = /^[0-9a-f]{40}$/u;
const APP_REVISION =
  revision.length === 40 && revisionPattern.test(revision)
    ? revision
    : undefined;

const withAppRevision = (
  properties: Record<string, unknown>,
): Record<string, unknown> => {
  const trustedProperties = { ...properties };
  // eslint-disable-next-line e18e/no-delete-property -- Invalid revisions must be absent, not undefined.
  delete trustedProperties['app_revision'];

  if (APP_REVISION !== undefined) {
    trustedProperties['app_revision'] = APP_REVISION;
  }

  return trustedProperties;
};

const client =
  POSTHOG_KEY === ''
    ? undefined
    : new PostHog(POSTHOG_KEY, {
        disableGeoip: true,
        enableExceptionAutocapture: false,
        flushAt: 20,
        flushInterval: 10_000,
        host: POSTHOG_HOST,
      });

export type DeliveryCounts = {
  attempted: number;
  confirmedSent: number;
  failedAttempted: number;
  notAttempted: null | number;
  skipped: number;
};
export type NotificationSentEvent = DeliveryCounts & {
  count: number;
  reason: RunReason;
  runId: string;
  source: string;
  success: boolean;
};
export type RunPhase =
  'commit' | 'cookie_acquisition' | 'cookie_validation' | 'delivery' | 'fetch';

export type RunReason =
  | 'commit_error'
  | 'completed'
  | 'cookie_acquisition_error'
  | 'cookie_validation_error'
  | 'delivery_error'
  | 'disabled'
  | 'empty'
  | 'fetch_error'
  | 'login_failed'
  | 'missing_webhook'
  | 'skipped';

export type ScrapeRunEvent = DeliveryCounts & {
  itemsFound: null | number;
  itemsNew: null | number;
  ms: number;
  outcome: 'delivered' | 'disabled' | 'empty' | 'failed' | 'partial';
  phase: RunPhase;
  reason: RunReason;
  runId: string;
  source: string;
  status: ScrapeRunStatus;
};

export type ScrapeRunStatus = 'error' | 'success';

export const captureNotificationSent = (event: NotificationSentEvent): void => {
  try {
    client?.capture({
      distinctId: SERVICE_NAME,
      event: 'notification_sent',
      options: EVENT_OPTIONS,
      properties: withAppRevision({
        attempted: event.attempted,
        confirmed_sent: event.confirmedSent,
        count: event.count,
        failed_attempted: event.failedAttempted,
        not_attempted: event.notAttempted,
        reason: event.reason,
        run_id: event.runId,
        service: SERVICE_NAME,
        skipped: event.skipped,
        source: event.source,
        success: event.success,
      }),
    });
  } catch {}
};

const SUMMARY_WINDOW_MS = 60 * 60_000;
const MAX_SUMMARY_SOURCES = 100;
const MAX_SUMMARY_SAMPLES = 1_000;

type RunSummary = {
  durations: number[];
  emptyRuns: number;
  itemsFoundMax: null | number;
  msMax: number;
  totalRuns: number;
};

const summaries = new Map<string, RunSummary>();
const summaryWindow: {
  closed: boolean;
  start: number;
  timer: ReturnType<typeof setInterval> | undefined;
} = { closed: false, start: 0, timer: undefined };

// Nearest-rank percentile over the sorted samples of one window.
const percentile = (sorted: number[], fraction: number): number =>
  sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? 0;

const flushScrapeSummaries = (): void => {
  const now = Date.now();
  const windowMinutes = Math.max(
    1,
    Math.round((now - summaryWindow.start) / 60_000),
  );
  summaryWindow.start = now;

  for (const [source, summary] of summaries) {
    const sorted = summary.durations.toSorted((a, b) => a - b);
    try {
      client?.capture({
        distinctId: SERVICE_NAME,
        event: 'scrape_summary',
        options: EVENT_OPTIONS,
        properties: withAppRevision({
          empty_runs: summary.emptyRuns,
          items_found_max: summary.itemsFoundMax,
          ms_max: summary.msMax,
          ms_p50: percentile(sorted, 0.5),
          ms_p95: percentile(sorted, 0.95),
          service: SERVICE_NAME,
          source,
          total_runs: summary.totalRuns,
          window_minutes: windowMinutes,
        }),
      });
    } catch {}
  }

  summaries.clear();
};

// Returns false when the run could not be summarized (after shutdown, or past
// the source cap), so the caller sends it as its own event instead.
const recordScrapeRun = (event: ScrapeRunEvent, empty: boolean): boolean => {
  if (summaryWindow.closed) return false;

  if (summaryWindow.timer === undefined) {
    summaryWindow.start = Date.now();
    summaryWindow.timer = setInterval(flushScrapeSummaries, SUMMARY_WINDOW_MS);
    summaryWindow.timer.unref();
  }

  let summary = summaries.get(event.source);
  if (summary === undefined) {
    if (summaries.size >= MAX_SUMMARY_SOURCES) return false;
    summary = {
      durations: [],
      emptyRuns: 0,
      itemsFoundMax: null,
      msMax: 0,
      totalRuns: 0,
    };
    summaries.set(event.source, summary);
  }

  summary.totalRuns += 1;
  if (empty) summary.emptyRuns += 1;
  if (summary.durations.length < MAX_SUMMARY_SAMPLES) {
    summary.durations.push(event.ms);
  }
  summary.msMax = Math.max(summary.msMax, event.ms);
  if (event.itemsFound !== null) {
    summary.itemsFoundMax = Math.max(
      summary.itemsFoundMax ?? 0,
      event.itemsFound,
    );
  }

  return true;
};

// Plain empty successes only feed the hourly `scrape_summary`; every other
// run is also sent as its own `scrape_run`.
export const captureScrapeRun = (event: ScrapeRunEvent): void => {
  if (client === undefined) return;

  const empty = event.outcome === 'empty' && event.status === 'success';
  let summarized = false;
  try {
    summarized = recordScrapeRun(event, empty);
  } catch {}

  if (empty && summarized) return;

  try {
    client.capture({
      distinctId: SERVICE_NAME,
      event: 'scrape_run',
      options: EVENT_OPTIONS,
      properties: withAppRevision({
        attempted: event.attempted,
        confirmed_sent: event.confirmedSent,
        failed_attempted: event.failedAttempted,
        items_found: event.itemsFound,
        items_new: event.itemsNew,
        ms: event.ms,
        not_attempted: event.notAttempted,
        outcome: event.outcome,
        phase: event.phase,
        reason: event.reason,
        run_id: event.runId,
        service: SERVICE_NAME,
        skipped: event.skipped,
        source: event.source,
        status: event.status,
      }),
    });
  } catch {}
};

const ERROR_NAME_PATTERN = /^[$A-Z_a-z][\w$]{0,63}$/u;
// A V8 frame: `at fn (file:line:col)`, `at file:line:col`, or a frame without a
// position such as `at Array.map (<anonymous>)`.
const CALL_FRAME_PATTERN = /^\s+at .+ \((?:.+:\d+:\d+|<anonymous>|native)\)$/u;
const LOCATION_FRAME_PATTERN = /^\s+at .+:\d+:\d+$/u;
const isStackFrame = (line: string): boolean =>
  CALL_FRAME_PATTERN.test(line) || LOCATION_FRAME_PATTERN.test(line);

const safeErrorName = (error: Error): string => {
  const { name } = error;

  return typeof name === 'string' && ERROR_NAME_PATTERN.test(name)
    ? name
    : 'Error';
};

// Returns the stack frame lines below the `Name: message` header, or an empty
// list unless the header matches the current message exactly and every
// remaining line is a V8 frame, so message text never leaks (also when the
// message was changed after the stack was built).
const stackFrames = (error: Error): string[] => {
  const { message, stack } = error;
  if (typeof stack !== 'string' || typeof message !== 'string') {
    return [];
  }

  const lines = stack.split('\n');
  const headerLength = message.split('\n').length;
  const header = lines.slice(0, headerLength).join('\n');
  if (message !== '' && !header.endsWith(`: ${message}`)) {
    return [];
  }

  const frames = lines.slice(headerLength);

  return frames.every((line) => isStackFrame(line)) ? frames : [];
};

// Keeps the error class and stack frames (file, function, line) but replaces
// the message with the category. A header is always present so the SDK never
// synthesizes a capture-site stack for a missing or empty stack.
const redactError = (error: unknown, category: ErrorCategory): Error => {
  let name = 'Error';
  let frames: string[] = [];
  if (category !== 'unknown') {
    try {
      name = safeErrorName(error as Error);
      frames = stackFrames(error as Error);
    } catch {
      name = 'Error';
      frames = [];
    }
  }

  const safeError = new Error(category);
  // eslint-disable-next-line unicorn/no-error-property-assignment -- Report the original class name.
  safeError.name = name;
  // eslint-disable-next-line unicorn/no-error-property-assignment -- Replace the message header but keep the frames.
  safeError.stack = [`${name}: ${category}`, ...frames].join('\n');

  return safeError;
};

export const captureException = (
  error: unknown,
  properties: {
    phase: 'recovery' | 'uncaught_exception' | 'unhandled_rejection' | RunPhase;
    reason: 'unexpected_error' | RunReason;
    runId?: string;
    source?: string;
  },
): void => {
  try {
    const category = errorCategory(error);
    client?.captureException(redactError(error, category), {
      distinctId: SERVICE_NAME,
      options: EVENT_OPTIONS,
      properties: withAppRevision({
        $exception_fingerprint: [
          properties.source ?? 'global',
          category,
          properties.phase,
          properties.reason,
        ].join(':'),
        category,
        phase: properties.phase,
        reason: properties.reason,
        run_id: properties.runId,
        service: SERVICE_NAME,
        source: properties.source,
      }),
    });
  } catch {}
};

const SHUTDOWN_TIMEOUT_MS = 2_000;

export const shutdownAnalytics = async (): Promise<void> => {
  if (client === undefined) {
    return;
  }

  clearInterval(summaryWindow.timer);
  summaryWindow.timer = undefined;
  summaryWindow.closed = true;
  flushScrapeSummaries();

  try {
    await Promise.race([client.shutdown(), setTimeout(SHUTDOWN_TIMEOUT_MS)]);
  } catch {
    logger.error('Failed to flush PostHog analytics');
  }
};
