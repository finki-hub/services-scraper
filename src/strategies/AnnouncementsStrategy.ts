import { WordPressStrategy } from './base/WordPressStrategy.js';

export class AnnouncementsStrategy extends WordPressStrategy {
  public collection = 'announcement';

  public override maxTextLength = 1_000;

  public override reportsEdits = true;
}
