import type { Cheerio } from 'cheerio';
import type { ContainerBuilder } from 'discord.js';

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
    const content =
      $element.find('.card-body > p').first().text().trim() || '?';

    return {
      component: this.createThesis($element, {
        accentColor,
        content,
        typeLabel: 'Магистерски труд',
      }),
      id: this.getId($element),
    };
  }

  protected createThesis(
    $element: Cheerio<Element>,
    details: {
      accentColor: number | undefined;
      content: string;
      typeLabel: string;
    },
  ): ContainerBuilder {
    const $student = this.getFact($element, 'Студент');
    // The index number was in the list until the site removed it.
    const parts = $student
      .find('span')
      .map((position) => normalize($student.find('span').eq(position).text()))
      .toArray();
    const student =
      parts.length > 1 ? parts.join(' - ') : normalize($student.text());
    const people = ['Ментор', 'Претседател', 'Член'].map((label) => ({
      label,
      name: truncateString(
        normalize(this.getFact($element, label).text()) || '?',
        100,
      ),
    }));

    return createThesisContainer({
      ...details,
      identity: truncateString(student || '?', 120),
      people,
      title: truncateString(this.getId($element) ?? '?'),
    });
  }

  // Each fact is a term (Студент, Ментор, ...) followed by its value.
  protected getFact($element: Cheerio<Element>, label: string) {
    const $terms = $element.find('dl.facts > dt');

    return $terms
      .filter((position) => normalize($terms.eq(position).text()) === label)
      .first()
      .next('dd');
  }
}
