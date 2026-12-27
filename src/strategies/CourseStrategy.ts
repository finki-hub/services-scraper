import type { Cheerio } from 'cheerio';

import {
  bold,
  ContainerBuilder,
  heading,
  HeadingLevel,
  hyperlink,
  TextDisplayBuilder,
} from 'discord.js';
import { Service } from 'finki-auth';

import type { CheerioElement as Element } from '../lib/Html.js';
import type { PostData } from '../lib/Post.js';

import {
  escapeDiscordText,
  escapeLinkText,
  truncateString,
} from '../utils/components.js';
import { formatHtmlContent } from '../utils/html-content.js';
import { HtmlStrategy } from './base/HtmlStrategy.js';

const COURSES_URL = 'https://courses.finki.ukim.mk';

const MAX_TEXT_LENGTH = 1_000;
// The picture of an author without one of their own.
const DEFAULT_IMAGE_REGEX = /\/core\/(?:\d+\/)?u\/f\d/u;

// Discord rejects any other link, which would hold back every post.
const isImageLink = (link: string): boolean =>
  ['http:', 'https:'].includes(URL.parse(link)?.protocol ?? '');

export class CourseStrategy extends HtmlStrategy {
  public idsSelector = '[title="Permanent link to this post"]';

  public postsSelector = 'article';

  public scraperService = Service.COURSES;

  public async getCookie(): Promise<string> {
    return this.getCasAuthCookie(Service.COURSES);
  }

  public getId($element: Cheerio<Element>): null | string {
    const id = $element.find(this.idsSelector).attr('href')?.trim();

    return id === undefined || id === '' ? null : id;
  }

  public getPostData($element: Cheerio<Element>): PostData {
    const link =
      $element.find('[title="Permanent link to this post"]').attr('href') ??
      null;

    const authorImage =
      $element.find('img[title*="Picture of"]').attr('src') ?? '';

    const $authorAnchor = $element.find('div.mb-3 a');

    const authorName = truncateString($authorAnchor.text().trim() || '?', 100);
    const authorLink = $authorAnchor.attr('href') ?? null;

    const { links, text } = formatHtmlContent(
      $element.find('div.post-content-container').html() ?? '',
      COURSES_URL,
      { maxLength: MAX_TEXT_LENGTH, moreUrl: link ?? undefined },
    );
    // A section holds at most three texts.
    const content = [text, links].filter((part) => part !== '').join('\n\n');

    const title = truncateString(
      $element.find('h4 > a:last-of-type').text().trim() || '?',
    );

    const textDisplayComponents = [
      new TextDisplayBuilder().setContent(
        authorLink === null
          ? bold(escapeDiscordText(authorName))
          : bold(hyperlink(escapeLinkText(authorName), authorLink)),
      ),
      new TextDisplayBuilder().setContent(
        link === null
          ? heading(escapeDiscordText(title), HeadingLevel.Three)
          : heading(hyperlink(escapeLinkText(title), link), HeadingLevel.Three),
      ),
      ...(content === '' ? [] : [new TextDisplayBuilder().setContent(content)]),
    ];

    const containerBuilder = new ContainerBuilder();

    const component =
      isImageLink(authorImage) && !DEFAULT_IMAGE_REGEX.test(authorImage)
        ? containerBuilder.addSectionComponents((sectionComponentBuilder) =>
            sectionComponentBuilder
              .setThumbnailAccessory((thumbnailBuilder) =>
                thumbnailBuilder.setURL(authorImage),
              )
              .addTextDisplayComponents(textDisplayComponents),
          )
        : containerBuilder.addTextDisplayComponents(textDisplayComponents);

    return {
      component,
      id: this.getId($element),
    };
  }
}
