import {
  bold,
  ContainerBuilder,
  heading,
  HeadingLevel,
  hyperlink,
} from 'discord.js';
import { z } from 'zod';

import type { PostData } from '../lib/Post.js';
import type {
  ScraperStrategy,
  StrategyContext,
  StrategyResult,
} from '../lib/Scraper.js';

import { getSnapshot, setSnapshot } from '../utils/cache.js';
import {
  addDays,
  type CalendarDiff,
  type CalendarEvent,
  type CalendarEvents,
  CalendarEventSchema,
  compareEvents,
  diffCalendar,
  formatCountdown,
  parseCalendar,
  toEventKey,
  toLocalDate,
} from '../utils/calendar.js';
import {
  escapeDiscordText,
  formatSections,
  truncateString,
} from '../utils/components.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';

const SNAPSHOT_KEY = 'calendar';
// Consecutive checks a change must survive, so that an edit in progress is not
// announced piece by piece.
const STABLE_CHECKS = 5;
const REMINDER_DAYS = 7;
// Reminders are sent in the morning instead of at midnight.
const REMINDER_HOUR = 9;
const MAX_NAME_LENGTH = 100;
const DAY_OFF_REGEX = /^неработ/iu;
const ICS_REGEX = /\.ics$/u;

const SnapshotSchema = z.object({
  events: z.record(z.string(), CalendarEventSchema),
  reminded: z.array(z.string()),
});

const hourFormat = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Europe/Skopje',
});

const formatDate = (date: string): string =>
  date.split('-').toReversed().join('.');

const formatDates = ({ end, start }: CalendarEvent): string =>
  start === end
    ? formatDate(start)
    : `${formatDate(start)} - ${formatDate(end)}`;

const formatName = ({ name }: CalendarEvent): string =>
  bold(escapeDiscordText(truncateString(name, MAX_NAME_LENGTH)));

const formatEvent = (event: CalendarEvent): string =>
  `- ${formatName(event)}: ${formatDates(event)}`;

const formatUpcoming = (event: CalendarEvent): string =>
  [formatEvent(event), formatCountdown(event.start)]
    .filter((part) => part !== undefined)
    .join(' · ');

const formatChange = ({
  current,
  previous,
}: CalendarDiff['changed'][number]): string => {
  const name =
    current.name === previous.name
      ? formatName(current)
      : `~~${formatName(previous)}~~ → ${formatName(current)}`;
  const dates =
    formatDates(current) === formatDates(previous)
      ? formatDates(current)
      : `~~${formatDates(previous)}~~ → ${formatDates(current)}`;

  return `- ${name}: ${dates}`;
};

const createPost = (
  link: string,
  { added, changed, removed }: CalendarDiff,
  upcoming: CalendarEvent[],
): PostData => {
  const text = formatSections([
    ['Наскоро започнува', upcoming.map(formatUpcoming)],
    ['Изменети датуми', changed.map(formatChange)],
    ['Додадени датуми', added.map(formatEvent)],
    ['Отстранети датуми', removed.map(formatEvent)],
  ]);

  return {
    component: new ContainerBuilder().addTextDisplayComponents(
      (display) =>
        display.setContent(
          heading(
            hyperlink('Академски календар', link.replace(ICS_REGEX, '.html')),
            HeadingLevel.Two,
          ),
        ),
      (display) => display.setContent(text),
    ),
    id: null,
  };
};

/**
 * Announces changes in the academic calendar, and its events a week ahead.
 */
export class CalendarStrategy implements ScraperStrategy {
  private pending: undefined | { checks: number; content: string };

  public async getChanges({
    link,
    scraperId,
  }: StrategyContext): Promise<StrategyResult> {
    const response = await fetchWithTimeout(link);

    if (!response.ok) {
      throw new HttpError(
        response.status,
        `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
      );
    }

    const events = parseCalendar(await response.text());
    const itemsFound = Object.keys(events).length;
    const now = Date.now();
    const today = toLocalDate(now);
    const saved = getSnapshot(scraperId, SNAPSHOT_KEY);
    const known =
      saved === undefined ? undefined : SnapshotSchema.parse(JSON.parse(saved));
    const diff = diffCalendar(known?.events ?? events, events, today);
    const hasChanges = Object.values(diff).some(({ length }) => length > 0);

    if (hasChanges && !this.isStable(diff)) {
      return { commit: () => {}, itemsFound, posts: [] };
    }

    if (!hasChanges) this.pending = undefined;

    const lastDate = addDays(today, REMINDER_DAYS);
    const upcoming = Object.values(events)
      .filter(
        ({ name, start }) =>
          start >= today && start <= lastDate && !DAY_OFF_REGEX.test(name),
      )
      .toSorted(compareEvents);
    // Changes are announced with their dates, and the first run is silent.
    const reminded = new Set(
      known === undefined
        ? upcoming.map(toEventKey)
        : [
            ...known.reminded,
            ...diff.added.map(toEventKey),
            ...diff.changed.map(({ current }) => toEventKey(current)),
          ],
    );
    const reminders =
      Number(hourFormat.format(now)) >= REMINDER_HOUR
        ? upcoming.filter((event) => !reminded.has(toEventKey(event)))
        : [];
    const sentKeys = new Set(reminders.map(toEventKey));

    return {
      commit: () => {
        this.save(
          scraperId,
          events,
          upcoming
            .map(toEventKey)
            .filter((key) => reminded.has(key) || sentKeys.has(key)),
        );
      },
      itemsFound,
      posts:
        hasChanges || reminders.length > 0
          ? [createPost(link, diff, reminders)]
          : [],
    };
  }

  private isStable(diff: CalendarDiff): boolean {
    const content = JSON.stringify(diff);
    const checks =
      this.pending?.content === content ? this.pending.checks + 1 : 1;
    this.pending = { checks, content };

    return checks >= STABLE_CHECKS;
  }

  private save(
    scraperId: string,
    events: CalendarEvents,
    reminded: string[],
  ): void {
    setSnapshot(scraperId, SNAPSHOT_KEY, JSON.stringify({ events, reminded }));
  }
}
