import * as cheerio from 'cheerio';

import type { WordPressItem } from './base/WordPressResponse.js';

import { formatDay, toLocalDate } from '../utils/calendar.js';
import { escapeDiscordText, truncateString } from '../utils/components.js';
import { ERROR_MESSAGES } from '../utils/constants.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';
import { logger } from '../utils/logger.js';
import { errorCategory } from '../utils/safe-error.js';
import {
  type PostDetail,
  WordPressStrategy,
} from './base/WordPressStrategy.js';

const EVENTS_URL = 'https://finki.ukim.mk/events/';
const DATE_REGEX = /^\d{2}\.\d{2}\.\d{4}$/u;
const MAX_PLACE_LENGTH = 100;

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'Europe/Skopje',
  year: 'numeric',
});

const normalize = (text: string): string =>
  text.replaceAll(/\s+/gu, ' ').trim();

export class EventsStrategy extends WordPressStrategy {
  public collection = 'event';

  public override reportsEdits = true;

  // The date and place of an event are only on the page that lists the events.
  protected override async fetchDetails(
    items: readonly WordPressItem[],
  ): Promise<ReadonlyMap<number, PostDetail>> {
    const details = new Map<number, PostDetail>();
    const today = toLocalDate(Date.now());

    try {
      const response = await fetchWithTimeout(EVENTS_URL);

      if (!response.ok) {
        throw new HttpError(
          response.status,
          `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
        );
      }

      const $ = cheerio.load(await response.text());

      $('a.events-page__card[href]').each((_, element) => {
        const $card = $(element);
        const url = URL.parse($card.attr('href') ?? '', EVENTS_URL)?.href;
        const date = normalize($card.find('.events-page__card-date').text());
        const item = items.find(({ link }) => link === url);

        if (item === undefined || !DATE_REGEX.test(date)) return;

        const place = normalize(
          $card.find('.home-event-card__location-text').text(),
        );
        const published = dateFormatter
          .format(item.date_gmt * 1_000)
          .replaceAll('/', '.');

        // An event without a date of its own shows when it was published.
        if (place === '' && date === published) return;

        const isoDate = date.split('.').toReversed().join('-');
        const day = formatDay(isoDate);

        details.set(item.id, {
          facts: place === '' ? date : `${date}, ${place}`,
          isOver: isoDate < today,
          line:
            place === ''
              ? `📅 ${day}`
              : `📅 ${day} · 📍 ${escapeDiscordText(truncateString(place, MAX_PLACE_LENGTH))}`,
        });
      });
    } catch (error) {
      // An event is still worth announcing without them.
      logger.warn(`Failed to fetch the event details: ${errorCategory(error)}`);
    }

    return details;
  }
}
