import { WordPressStrategy } from './base/WordPressStrategy.js';

export class JobsStrategy extends WordPressStrategy {
  public collection = 'jobs-and-internships';

  public override maxTextLength = 1_000;

  public override reportsEdits = true;
}
