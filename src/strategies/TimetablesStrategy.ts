import { fetchScheduleLinks, NOTICE_BOARD_URL } from '../utils/notice-board.js';
import {
  type ContentLinks,
  WordPressStrategy,
} from './base/WordPressStrategy.js';

export class TimetablesStrategy extends WordPressStrategy {
  public collection = 'schedule';

  public override includeContent = false;

  // Schedule pages are empty; only the notice board links to the schedules.
  protected override async fetchContentLinks(): Promise<ContentLinks> {
    const links = await fetchScheduleLinks();
    const byTitle = new Map<string, string>();

    for (const { link, title } of links) {
      if (!byTitle.has(title)) byTitle.set(title, link);
    }

    return { byTitle, fallback: NOTICE_BOARD_URL };
  }
}
