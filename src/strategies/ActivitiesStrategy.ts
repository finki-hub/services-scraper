import type { Cheerio } from 'cheerio';

import {
  bold,
  ContainerBuilder,
  heading,
  HeadingLevel,
  hyperlink,
  SeparatorSpacingSize,
} from 'discord.js';
import { Service } from 'finki-auth';

import type { CheerioElement as Element } from '../lib/Html.js';
import type { PostData } from '../lib/Post.js';

import {
  escapeDiscordText,
  escapeLinkText,
  truncateString,
} from '../utils/components.js';
import { ACTIVITY_TYPES } from '../utils/constants.js';
import { HtmlStrategy } from './base/HtmlStrategy.js';

const whitespaceRegex = /\s+/u;

export class ActivitiesStrategy extends HtmlStrategy {
  public idsSelector = 'li.activity';

  // Course pages list activities by section, so a new one can be anywhere.
  public override newestFirst = false;

  public postsSelector = 'li.activity';

  public scraperService = Service.COURSES;

  public async getCookie(): Promise<string> {
    return this.getCasAuthCookie(Service.COURSES);
  }

  public getId($element: Cheerio<Element>): null | string {
    const id = $element.attr('data-id')?.trim();

    return id === undefined || id === '' ? null : id;
  }

  public getPostData($element: Cheerio<Element>): PostData {
    const name = truncateString(
      $element.find('div.activity-item').attr('data-activityname')?.trim() ??
        '?',
    );

    const link =
      $element.find('div.activityname > a').attr('href')?.trim() ?? null;

    const description =
      $element.find('div.activity-altcontent').text().trim() || null;

    const classString = $element.attr('class') ?? '';
    const rawType = classString.split(whitespaceRegex)[2] ?? '';
    const type = ACTIVITY_TYPES[rawType] ?? null;

    const component = new ContainerBuilder().addTextDisplayComponents(
      (textDisplayComponent) =>
        textDisplayComponent.setContent(
          link === null
            ? heading(escapeDiscordText(name), HeadingLevel.Two)
            : heading(hyperlink(escapeLinkText(name), link), HeadingLevel.Two),
        ),
    );

    if (type !== null) {
      component.addTextDisplayComponents((textDisplayComponent) =>
        textDisplayComponent.setContent(`${bold('Тип:')} ${type}`),
      );
    }

    if (description !== null) {
      component
        .addSeparatorComponents((separatorComponent) =>
          separatorComponent.setSpacing(SeparatorSpacingSize.Large),
        )
        .addTextDisplayComponents((textDisplayComponent) =>
          textDisplayComponent.setContent(
            escapeDiscordText(truncateString(description)),
          ),
        );
    }

    return {
      component,
      id: this.getId($element),
    };
  }
}
