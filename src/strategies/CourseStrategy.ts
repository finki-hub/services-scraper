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
  encodeLink,
  escapeDiscordText,
  escapeLinkText,
  truncateString,
} from '../utils/components.js';
import { formatDeadline } from '../utils/deadlines.js';
import { formatHtmlContent, readPlainContent } from '../utils/html-content.js';
import { HtmlStrategy } from './base/HtmlStrategy.js';

const COURSES_URL = 'https://courses.finki.ukim.mk';

const MAX_TEXT_LENGTH = 1_000;
// Of the text, links and files, so that the message is not too long to send.
const MAX_CONTENT_LENGTH = 3_000;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}/u;
// The picture of an author without one of their own.
const DEFAULT_IMAGE_REGEX = /\/core\/(?:\d+\/)?u\/f\d/u;

// Discord rejects any other link, which would hold back every post.
const isImageLink = (link: string): boolean =>
  ['http:', 'https:'].includes(URL.parse(link)?.protocol ?? '');

// Files are below the text of a post, not in it. Pictures are not links.
const formatFiles = ($element: Cheerio<Element>, maxLength: number): string => {
  const $files = $element
    .find(
      'a[href*="/mod_forum/attachment/"], img[src*="/mod_forum/attachment/"]',
    )
    .not('.post-content-container *');
  const lines: string[] = [];
  let length = 0;

  for (let index = 0; index < $files.length; index++) {
    const $file = $files.eq(index);
    const url = URL.parse(
      $file.attr('href') ?? $file.attr('src') ?? '',
      COURSES_URL,
    )?.href;

    if (url === undefined) continue;

    const name = truncateString($file.text().trim() || 'Слика', 100);
    const line = `📄 ${hyperlink(escapeLinkText(name), encodeLink(url))}`;

    if (length + line.length >= maxLength) continue;

    lines.push(line);
    length += line.length + 1;
  }

  return lines.join('\n');
};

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

    const html = $element.find('div.post-content-container').html() ?? '';
    const { links, text } = formatHtmlContent(html, COURSES_URL, {
      maxLength: MAX_TEXT_LENGTH,
      moreUrl: link ?? undefined,
    });
    const files = formatFiles(
      $element,
      MAX_CONTENT_LENGTH - text.length - links.length,
    );
    // A section holds at most three texts.
    const content = [text, links, files]
      .filter((part) => part !== '')
      .join('\n\n');

    const title = truncateString(
      $element.find('h4 > a:last-of-type').text().trim() || '?',
    );
    const published = DATE_REGEX.exec(
      $element.find('time').attr('datetime') ?? '',
    )?.[0];
    const deadline =
      published &&
      formatDeadline(
        readPlainContent(html, COURSES_URL, title).lines,
        published,
      );

    const textDisplayComponents = [
      new TextDisplayBuilder().setContent(
        authorLink === null
          ? bold(escapeDiscordText(authorName))
          : bold(hyperlink(escapeLinkText(authorName), authorLink)),
      ),
      new TextDisplayBuilder().setContent(
        [
          link === null
            ? heading(escapeDiscordText(title), HeadingLevel.Three)
            : heading(
                hyperlink(escapeLinkText(title), link),
                HeadingLevel.Three,
              ),
          ...(deadline ? [deadline] : []),
        ].join('\n'),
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
