import type { Cheerio } from 'cheerio';

import { Service } from 'finki-auth';

import type { CheerioElement as Element } from '../lib/Html.js';
import type { PostData } from '../lib/Post.js';

import { truncateString } from '../utils/components.js';
import { createThesisContainer } from '../utils/thesis.js';
import { HtmlStrategy } from './base/HtmlStrategy.js';

const normalize = (text: string) => text.replaceAll(/\s+/gu, ' ').trim();

export class MastersStrategy extends HtmlStrategy {
  // The title is the ID, as before the site's redesign, so the theses posted
  // then are not posted again.
  public idsSelector = '.card-header h2';

  public postsSelector = 'article.thesis-card';

  public scraperService = Service.MASTERS;

  public async getCookie(): Promise<string> {
    return this.getCasAuthCookie(Service.MASTERS);
  }

  public getId($element: Cheerio<Element>): null | string {
    const id = normalize($element.find(this.idsSelector).text());

    return id === '' ? null : id;
  }

  public getPostData(
    $element: Cheerio<Element>,
    accentColor?: number,
  ): PostData {
    const title = truncateString(this.getId($element) ?? '?');

    // Each fact is a term (Студент, Ментор, ...) followed by its value.
    const $terms = $element.find('dl.facts > dt');
    const fact = (label: string) =>
      $terms
        .filter((position) => normalize($terms.eq(position).text()) === label)
        .first()
        .next('dd');
    const factText = (label: string) => normalize(fact(label).text()) || '?';

    const $student = fact('Студент').find('span');
    const index = normalize($student.eq(0).text()) || '?';
    const student = truncateString(
      normalize($student.eq(1).text()) || '?',
      100,
    );

    const mentor = truncateString(factText('Ментор'), 100);
    const president = truncateString(factText('Претседател'), 100);
    const member = truncateString(factText('Член'), 100);
    const content =
      $element.find('.card-body > p').first().text().trim() || '?';

    const component = createThesisContainer({
      accentColor,
      content,
      identity: `${index} - ${student}`,
      people: [
        { label: 'Ментор', name: mentor },
        { label: 'Претседател', name: president },
        { label: 'Член', name: member },
      ],
      title,
      typeLabel: 'Магистерски труд',
    });

    return {
      component,
      id: this.getId($element),
    };
  }
}
