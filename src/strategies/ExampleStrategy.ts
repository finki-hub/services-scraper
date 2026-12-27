import type { Cheerio } from 'cheerio';

import { ContainerBuilder, heading, HeadingLevel, hyperlink } from 'discord.js';

import type { CheerioElement as Element } from '../lib/Html.js';
import type { PostData } from '../lib/Post.js';

import {
  escapeDiscordText,
  escapeLinkText,
  truncateString,
} from '../utils/components.js';
import { HtmlStrategy } from './base/HtmlStrategy.js';

export class ExampleStrategy extends HtmlStrategy {
  public idsSelector = 'Selector for a unique identifier within each container';

  public postsSelector = 'Selector for all data containers';

  // Function for returning the ID of each data container
  public getId($element: Cheerio<Element>): null | string {
    const url = $element.find(this.idsSelector).attr('href')?.trim();

    return url === undefined || url === '' ? null : url;
  }

  // Function for returning a component representation of each data container
  public getPostData($element: Cheerio<Element>): PostData {
    const url = $element.find('a').attr('href')?.trim();
    const link = url ?? null;

    const title = truncateString($element.find('a').text().trim() || '?');

    const component = new ContainerBuilder().addTextDisplayComponents(
      (textDisplayComponent) =>
        textDisplayComponent.setContent(
          heading(
            link === null
              ? escapeDiscordText(title)
              : hyperlink(escapeLinkText(title), link),
            HeadingLevel.Two,
          ),
        ),
    );

    return {
      component,
      id: this.getId($element),
    };
  }
}
