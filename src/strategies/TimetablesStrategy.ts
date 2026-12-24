import * as cheerio from 'cheerio';

import { ERROR_MESSAGES } from '../utils/constants.js';
import { fetchWithTimeout } from '../utils/fetch.js';
import { HttpError } from '../utils/http-error.js';
import {
  type ContentLinks,
  plainText,
  WordPressStrategy,
} from './base/WordPressStrategy.js';

const NOTICE_BOARD_URL = 'https://finki.ukim.mk/announcements/';

const normalizeLink = (href: string): string | undefined => {
  const url = URL.parse(href, NOTICE_BOARD_URL);

  if (url === null || !['http:', 'https:'].includes(url.protocol)) {
    return undefined;
  }

  // SharePoint's per-share correlation ID; the same file can have several.
  url.searchParams.delete('CID');

  return url.href
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('[', '%5B')
    .replaceAll(']', '%5D');
};

export class TimetablesStrategy extends WordPressStrategy {
  public collection = 'schedule';

  public override includeContent = false;

  // Schedule pages are empty; only the notice board links to the schedules.
  protected override async fetchContentLinks(): Promise<ContentLinks> {
    const response = await fetchWithTimeout(NOTICE_BOARD_URL);

    if (!response.ok) {
      throw new HttpError(
        response.status,
        `${ERROR_MESSAGES.badResponseCode}: ${response.status}`,
      );
    }

    const $ = cheerio.load(await response.text());
    const byTitle = new Map<string, string>();

    for (const card of $('a.schedule-card[href]')) {
      const title = plainText(
        $(card).find('.schedule-card__heading').html() ?? '',
      );
      const link = normalizeLink($(card).attr('href') ?? '');

      if (title !== '' && link !== undefined && !byTitle.has(title)) {
        byTitle.set(title, link);
      }
    }

    return { byTitle, fallback: NOTICE_BOARD_URL };
  }
}
