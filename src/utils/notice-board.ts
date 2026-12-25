import * as cheerio from 'cheerio';

import { ERROR_MESSAGES } from './constants.js';
import { fetchWithTimeout } from './fetch.js';
import { HttpError } from './http-error.js';

export const NOTICE_BOARD_URL = 'https://finki.ukim.mk/announcements/';

const normalizeLink = (href: string): string | undefined => {
  // Placeholders would otherwise resolve to the notice board itself.
  if (href.trim() === '' || href.trimStart().startsWith('#')) return undefined;

  const url = URL.parse(href, NOTICE_BOARD_URL);

  if (url === null || !['http:', 'https:'].includes(url.protocol)) {
    return undefined;
  }

  // A correlation ID; links to the same file can have different ones.
  if (url.hostname.endsWith('.sharepoint.com')) {
    url.searchParams.delete('CID');
  }

  return url.href
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('[', '%5B')
    .replaceAll(']', '%5D');
};

// Schedule links from the notice board, by title.
export const fetchScheduleLinks = async (): Promise<Map<string, string>> => {
  const response = await fetchWithTimeout(NOTICE_BOARD_URL);

  if (!response.ok) {
    throw new HttpError(
      response.status,
      `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
    );
  }

  const $ = cheerio.load(await response.text());
  const links = new Map<string, string>();
  let hasCards = false;

  for (const card of $('a.schedule-card[href]')) {
    const title = $(card)
      .find('.schedule-card__heading')
      .text()
      .replaceAll(/\s+/gu, ' ')
      .trim();
    const link = normalizeLink($(card).attr('href') ?? '');

    hasCards ||= title !== '';

    if (title !== '' && link !== undefined && !links.has(title)) {
      links.set(title, link);
    }
  }

  // The layout has probably changed. Failing sends an alert, and changes are
  // announced once the cards can be read again.
  if (!hasCards) {
    throw new Error(ERROR_MESSAGES.postsNotFound);
  }

  return links;
};
