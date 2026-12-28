import { MessageFlagsBitField, WebhookClient } from 'discord.js';
import { isCookieHeaderValid } from 'finki-auth';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { type Logger } from 'pino';

import { getConfigProperty } from './configuration/config.js';
import {
  type ScraperConfig,
  type ScraperStrategy,
  type StrategyResult,
} from './lib/Scraper.js';
import {
  captureException,
  captureNotificationSent,
  captureScrapeRun,
  type ScrapeRunEvent,
} from './utils/analytics.js';
import { createMentionComponent } from './utils/components.js';
import { ERROR_MESSAGES, LOG_MESSAGES, USER_AGENT } from './utils/constants.js';
import {
  type MaterializedBatch,
  materializeDeliveryBatches,
  splitBatch,
  withAccentColor,
} from './utils/delivery.js';
import {
  formatSafeErrorDetails,
  getSafeErrorDetails,
} from './utils/error-details.js';
import { beat } from './utils/heartbeat.js';
import { attachImages } from './utils/images.js';
import { logger } from './utils/logger.js';
import { errorCategory } from './utils/safe-error.js';
import { createStrategy } from './utils/strategies.js';
import { errorWebhook } from './utils/webhooks.js';

const ERROR_ALERT_COOLDOWN_MS = 6 * 60 * 60_000;
const MAX_ERROR_BACKOFF_MS = 15 * 60_000;
const RECOVERY_SUCCESS_THRESHOLD = 2;

type PendingDelivery = {
  batches: MaterializedBatch[];
  commit: () => void;
  cursor: number;
  delivered: boolean;
  itemsFound: number;
  itemsNew: number;
  preflightError?: Error;
  skipped: number;
};

export class Scraper {
  public get name() {
    return this.scraperName;
  }

  private alertActive = false;

  private consecutiveFailures = 0;

  private consecutiveSuccesses = 0;

  private cookie: string | undefined;

  private readonly lastErrorAlerts = new Map<
    ScrapeRunEvent['reason'],
    number
  >();

  private readonly logger: Logger;

  private pendingDelivery: PendingDelivery | undefined;

  private readonly scraperConfig: ScraperConfig;

  private readonly scraperName: string;

  private readonly strategy: ScraperStrategy;

  private readonly webhook?: WebhookClient;

  public constructor(scraperName: string) {
    const scraper = getConfigProperty('scrapers')[scraperName];

    if (scraper === undefined) {
      throw new Error(`[${scraperName}] ${ERROR_MESSAGES.scraperNotFound}`);
    }

    this.scraperName = scraperName;
    this.scraperConfig = scraper;
    this.strategy = createStrategy(this.scraperConfig.strategy);
    this.logger = logger;

    const webhookUrl =
      this.scraperConfig.webhook ?? getConfigProperty('webhook');

    if (webhookUrl !== '') {
      this.webhook = new WebhookClient({ url: webhookUrl });
    }
  }

  public static async sleep(ms: number): Promise<void> {
    await setTimeout(ms);
  }

  public async run(): Promise<void> {
    while (true) {
      const start = performance.now();
      const run: ScrapeRunEvent = {
        attempted: 0,
        confirmedSent: 0,
        failedAttempted: 0,
        itemsFound: null,
        itemsNew: null,
        ms: 0,
        notAttempted: null,
        outcome: 'failed',
        phase: 'cookie_validation',
        reason: 'completed',
        runId: randomUUID(),
        skipped: 0,
        source: this.scraperName,
        status: 'success',
      };
      this.logger.info(`[${this.scraperName}] ${LOG_MESSAGES.searching}`);

      try {
        if (this.pendingDelivery === undefined) {
          await this.validateCookie();
        }
        await this.getAndSendPosts(run);
      } catch (error) {
        run.status = 'error';
        run.outcome = 'failed';
        if (run.reason !== 'missing_webhook' && run.reason !== 'login_failed') {
          const reasons = {
            /* eslint-disable camelcase -- Fixed telemetry phase names. */
            commit: 'commit_error',
            cookie_acquisition: 'cookie_acquisition_error',
            cookie_validation: 'cookie_validation_error',
            delivery: 'delivery_error',
            fetch: 'fetch_error',
            /* eslint-enable camelcase -- Fixed telemetry phase names. */
          } as const;
          run.reason = reasons[run.phase];
        }
        if (run.phase === 'cookie_validation') this.cookie = undefined;
        await this.handleError(error, run);
      } finally {
        run.ms = Math.round(performance.now() - start);
        captureScrapeRun(run);
      }

      const failed = run.status === 'error';

      await this.trackRunOutcome(failed);
      const delay = this.getNextDelay(failed);
      if (!failed) await beat(delay);
      await Scraper.sleep(delay);
    }
  }

  public async validateCookie(): Promise<void> {
    const usesCookies = this.strategy.getCookie !== undefined;

    if (!usesCookies || (await this.isCookieValid(this.cookie))) return;

    this.logger.info(`[${this.scraperName}] ${LOG_MESSAGES.cookieInvalid}`);
    this.cookie = undefined;
  }

  private captureDeliveryOutcome(run: ScrapeRunEvent, success: boolean): void {
    let reason: ScrapeRunEvent['reason'] = 'delivery_error';
    if (success) reason = run.skipped > 0 ? 'skipped' : 'completed';
    else if (run.reason === 'missing_webhook') reason = 'missing_webhook';
    captureNotificationSent({
      attempted: run.attempted,
      confirmedSent: run.confirmedSent,
      count: run.confirmedSent,
      failedAttempted: run.failedAttempted,
      notAttempted: run.notAttempted,
      reason,
      runId: run.runId,
      skipped: run.skipped,
      source: this.scraperName,
      success,
    });
  }

  private commitEmptyResult(run: ScrapeRunEvent, commit: () => void): void {
    this.logger.info(`[${this.scraperName}] ${LOG_MESSAGES.noNewPosts}`);
    run.outcome = 'empty';
    run.reason = 'empty';
    run.phase = 'commit';
    commit();
  }

  private commitPendingDelivery(
    run: ScrapeRunEvent,
    pending: PendingDelivery,
    sendPosts: boolean,
  ): void {
    if (!sendPosts) {
      run.outcome = 'disabled';
      run.reason = 'disabled';
    } else if (run.skipped > 0) {
      run.outcome = 'partial';
      run.reason = 'skipped';
    } else {
      run.outcome = 'delivered';
      run.reason = 'completed';
    }
    run.phase = 'commit';
    pending.commit();
    this.pendingDelivery = undefined;
  }

  private countPendingPosts(pending: PendingDelivery): number {
    return pending.batches.length === 0 && pending.cursor === 0
      ? Math.max(0, pending.itemsNew - pending.skipped)
      : pending.batches
          .slice(pending.cursor)
          .reduce((total, batch) => total + batch.postCount, 0);
  }

  private createPendingDelivery(
    result: StrategyResult,
    run: ScrapeRunEvent,
  ): PendingDelivery {
    const pending: PendingDelivery = {
      batches: [],
      commit: result.commit,
      cursor: 0,
      delivered: false,
      itemsFound: result.itemsFound ?? result.posts.length,
      itemsNew: result.posts.length,
      skipped: 0,
    };

    if (getConfigProperty('sendPosts')) {
      run.phase = 'delivery';
      try {
        const mention =
          this.scraperConfig.role === undefined ||
          this.scraperConfig.role === ''
            ? undefined
            : createMentionComponent(this.scraperConfig.role);
        const { batches, shortenedPostCount, skippedPostCount } =
          materializeDeliveryBatches(
            result.posts.map(({ component }) =>
              withAccentColor(component, this.scraperConfig.accentColor),
            ),
            mention,
          );
        pending.batches = batches;
        pending.skipped = skippedPostCount;

        this.logOversizedPosts(shortenedPostCount, skippedPostCount);

        if (batches.length === 0 && result.posts.length > 0) {
          pending.preflightError = new Error('undeliverable_posts');
        }
      } catch (error) {
        pending.preflightError =
          error instanceof Error
            ? error
            : new Error('delivery_preflight_error');
      }
    }

    // A pending delivery that cannot be materialized would be retried forever
    // without refetching. Only retain it once preflight has succeeded; the next
    // cycle then fetches fresh posts instead of repeating the same failure.
    if (pending.preflightError === undefined) {
      this.pendingDelivery = pending;
    }

    return pending;
  }

  private async deliverPending(
    pending: PendingDelivery,
    run: ScrapeRunEvent,
  ): Promise<void> {
    try {
      if (pending.preflightError !== undefined) {
        throw pending.preflightError;
      }
      if (this.webhook === undefined) {
        run.reason = 'missing_webhook';
        throw new Error('missing_webhook');
      }
      await this.sendPendingBatches(pending, this.webhook, run);
      logger.info(`[${this.scraperName}] ${LOG_MESSAGES.sentNewPosts}`);
    } catch (error) {
      this.captureDeliveryOutcome(run, false);
      throw error;
    }
    this.captureDeliveryOutcome(run, true);
  }

  private async fetchStrategyResult(maxPosts: number): Promise<StrategyResult> {
    return this.strategy.getChanges({
      accentColor: this.scraperConfig.accentColor,
      cookie: this.cookie,
      link: this.scraperConfig.link,
      maxPosts,
      scraperId: this.scraperName,
    });
  }

  private async getAndSendPosts(run: ScrapeRunEvent): Promise<void> {
    const maxPosts =
      this.scraperConfig.maxPosts ?? getConfigProperty('maxPosts');

    let pending = this.pendingDelivery;
    if (pending === undefined) {
      run.phase = 'cookie_acquisition';
      if (this.cookie === undefined && this.strategy.getCookie !== undefined) {
        this.cookie = await this.strategy.getCookie();
        logger.info(`[${this.scraperName}] ${LOG_MESSAGES.fetchedCookie}`);
      }

      run.phase = 'fetch';
      let strategyResult: StrategyResult;

      try {
        strategyResult = await this.fetchStrategyResult(maxPosts);
      } catch (error) {
        if (await this.isLoginFailure(error)) {
          run.reason = 'login_failed';
          this.cookie = undefined;
        }

        throw error;
      }

      this.setFetchedRunCounts(run, strategyResult);
      if (strategyResult.posts.length === 0) {
        this.commitEmptyResult(run, strategyResult.commit);
        return;
      }

      pending = this.createPendingDelivery(strategyResult, run);
    } else {
      run.phase = 'fetch';
    }

    run.itemsFound = pending.itemsFound;
    run.itemsNew = pending.itemsNew;
    run.notAttempted = this.countPendingPosts(pending);
    run.skipped = pending.skipped;
    const sendPosts = getConfigProperty('sendPosts');

    if (sendPosts) {
      run.phase = 'delivery';
      await this.deliverPending(pending, run);
    }

    this.commitPendingDelivery(run, pending, sendPosts);
  }

  private getNextDelay(failed: boolean): number {
    if (!failed) {
      return (
        this.scraperConfig.successDelay ?? getConfigProperty('successDelay')
      );
    }

    const baseDelay = getConfigProperty('errorDelay');
    const cap = Math.max(baseDelay, MAX_ERROR_BACKOFF_MS);
    const exponent = Math.min(this.consecutiveFailures - 1, 10);

    return Math.min(baseDelay * 2 ** exponent, cap);
  }

  private async handleError(
    error: unknown,
    run: ScrapeRunEvent,
  ): Promise<void> {
    captureException(error, {
      phase: run.phase,
      reason: run.reason,
      runId: run.runId,
      source: this.scraperName,
    });
    const category = errorCategory(error);
    const safeDetails = formatSafeErrorDetails(getSafeErrorDetails(error));
    const webhookMessage = [
      `❌ Error in **${this.scraperName}**`,
      `Run: ${run.runId}`,
      `Phase: ${run.phase}`,
      `Reason: ${run.reason}`,
      `Category: ${category}`,
      ...(safeDetails === '' ? [] : [`Details: ${safeDetails}`]),
    ].join('\n');
    this.logger.error(webhookMessage);

    const webhook = errorWebhook ?? this.webhook;

    if (webhook === undefined || !this.shouldNotifyError(run.reason)) {
      return;
    }

    try {
      await webhook.send({
        content: webhookMessage,
        username: this.scraperConfig.name ?? this.scraperName,
      });
      this.alertActive = true;
      this.lastErrorAlerts.set(run.reason, Date.now());
    } catch {
      this.logger.error(
        `[${this.scraperName}] Run: ${run.runId} Failed to send error to webhook`,
      );
    }
  }

  private async isCookieValid(cookie: string | undefined): Promise<boolean> {
    return (
      this.strategy.scraperService !== undefined &&
      cookie !== undefined &&
      cookie !== '' &&
      (await isCookieHeaderValid({
        cookieHeader: cookie,
        service: this.strategy.scraperService,
        userAgent: USER_AGENT,
      }))
    );
  }

  // A site can fail to log in without an error, which only shows when its page
  // cannot be read.
  private async isLoginFailure(error: unknown): Promise<boolean> {
    const { status } = getSafeErrorDetails(error);

    if (
      this.cookie === undefined ||
      this.strategy.scraperService === undefined ||
      (status !== undefined && status >= 500)
    ) {
      return false;
    }

    try {
      return !(await this.isCookieValid(this.cookie));
    } catch {
      return false;
    }
  }

  // Discord rejects an invalid message on every retry. Resend its posts one by
  // one, and skip a post that is still rejected on its own.
  private isolateRejectedBatch(
    pending: PendingDelivery,
    batch: MaterializedBatch,
    run: ScrapeRunEvent,
  ): void {
    if (batch.postCount > 1) {
      pending.batches.splice(pending.cursor, 1, ...splitBatch(batch));
      run.notAttempted = (run.notAttempted ?? 0) + batch.postCount;
      return;
    }

    pending.cursor += 1;
    pending.skipped += 1;
    run.skipped = pending.skipped;
    this.logger.error(
      `[${this.scraperName}] Skipped a post rejected by Discord`,
    );
  }

  private logOversizedPosts(shortened: number, skipped: number): void {
    if (shortened > 0) {
      this.logger.warn(
        `[${this.scraperName}] Shortened ${shortened} oversized post(s)`,
      );
    }
    if (skipped > 0) {
      this.logger.error(
        `[${this.scraperName}] Skipped ${skipped} oversized post(s)`,
      );
    }
  }

  private async notifyRecovery(failedRuns: number): Promise<void> {
    const webhook = errorWebhook ?? this.webhook;

    if (webhook === undefined) {
      return;
    }

    try {
      await webhook.send({
        content: `✅ Recovered in **${this.scraperName}** after ${failedRuns} failed run(s)`,
        username: this.scraperConfig.name ?? this.scraperName,
      });
    } catch {
      this.logger.error(
        `[${this.scraperName}] Failed to send recovery to webhook`,
      );
    }
  }

  private async resetFailureState(): Promise<void> {
    const failedRuns = this.consecutiveFailures;
    const shouldNotify = this.alertActive;

    this.consecutiveFailures = 0;
    this.consecutiveSuccesses = 0;
    this.alertActive = false;
    this.lastErrorAlerts.clear();

    if (shouldNotify && failedRuns > 0) {
      await this.notifyRecovery(failedRuns);
    }
  }

  private async sendBatch(
    batch: MaterializedBatch,
    webhook: WebhookClient,
  ): Promise<void> {
    const { role } = this.scraperConfig;
    const message = {
      allowedMentions: {
        parse: [],
        roles: role === undefined || role === '' ? [] : [role],
      },
      components: batch.components,
      flags: MessageFlagsBitField.Flags.IsComponentsV2,
      username: this.scraperConfig.name ?? this.scraperName,
      withComponents: true,
    } as const;
    const { components, files } = await attachImages(batch.components);

    try {
      await webhook.send({ ...message, components, files });
    } catch (error) {
      const { status } = getSafeErrorDetails(error);

      if (files.length === 0 || (status !== 400 && status !== 413)) throw error;

      // Discord may have rejected only the images, so link to them instead.
      await webhook.send(message);
    }
  }

  private async sendPendingBatches(
    pending: PendingDelivery,
    webhook: WebhookClient,
    run: ScrapeRunEvent,
  ): Promise<void> {
    let rejection: Error | undefined;

    while (pending.cursor < pending.batches.length) {
      const batch = pending.batches[pending.cursor];
      if (batch === undefined) return;
      try {
        run.attempted += batch.postCount;
        run.notAttempted = Math.max(
          0,
          (run.notAttempted ?? 0) - batch.postCount,
        );
        await this.sendBatch(batch, webhook);
        // Advance immediately after Discord acknowledges the message, before
        // analytics or other fallible work can interrupt this run.
        pending.cursor += 1;
        pending.delivered = true;
        run.confirmedSent += batch.postCount;
      } catch (error) {
        if (getSafeErrorDetails(error).status !== 400) {
          run.failedAttempted += batch.postCount;
          throw error;
        }
        rejection =
          error instanceof Error ? error : new Error('delivery_rejected');
        run.attempted -= batch.postCount;
        this.isolateRejectedBatch(pending, batch, run);
      }
    }

    // Nothing was accepted, so the problem may not be the posts themselves.
    // Fail and refetch instead of marking them as seen.
    if (rejection === undefined || pending.delivered) {
      return;
    }

    this.pendingDelivery = undefined;
    throw rejection;
  }

  private setFetchedRunCounts(
    run: ScrapeRunEvent,
    result: StrategyResult,
  ): void {
    run.itemsFound = result.itemsFound ?? result.posts.length;
    run.itemsNew = result.posts.length;
    run.notAttempted = result.posts.length;
  }

  private shouldNotifyError(reason: ScrapeRunEvent['reason']): boolean {
    const lastAlert = this.lastErrorAlerts.get(reason);

    return (
      lastAlert === undefined ||
      Date.now() - lastAlert >= ERROR_ALERT_COOLDOWN_MS
    );
  }

  private async trackRunOutcome(failed: boolean): Promise<void> {
    if (failed) {
      this.consecutiveFailures += 1;
      this.consecutiveSuccesses = 0;
      return;
    }

    this.consecutiveSuccesses += 1;

    if (this.consecutiveSuccesses >= RECOVERY_SUCCESS_THRESHOLD) {
      await this.resetFailureState();
    }
  }
}
