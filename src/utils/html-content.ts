import * as cheerio from 'cheerio';
import { hyperlink } from 'discord.js';

import { encodeLink, escapeDiscordText, truncateString } from './components.js';

const MAX_VISIBLE_LENGTH = 500;
// Addresses count towards Discord's limit of 4,000 characters per message.
const MAX_TEXT_LENGTH = 1_700;
const MAX_LINKS_LENGTH = 900;
const MAX_LABEL_LENGTH = 80;
const BLOCK_SELECTOR =
  'blockquote, div, figure, h1, h2, h3, h4, h5, h6, hr, li, ol, p, pre, ul';
const DOCUMENT_REGEX = /\.(?:docx?|odt|pdf|pptx?|rar|xlsx?|zip)$/iu;
const TRACKING_REGEX = /^(?:fbclid|gclid|utm_.+)$/u;
const ADDRESS_REGEX = /^(?:https?:\/\/|w{3}\.)/iu;
// Symbols that mark links, line breaks and list items in the text.
const LINK = '␟';
const BREAK = '␤';
const ITEM = '␞';
const MARKER_REGEX = /[␞␟␤]/gu;
const LINK_REGEX = /␟(?<index>\d+)␟/u;
const ITEM_START_REGEX = /␞[\s␤]+/gu;
const LEADING_SPACE_REGEX = /^\s/u;
const TRAILING_SPACE_REGEX = /\s$/u;

export type HtmlContent = {
  // Documents, and links that are missing from the text.
  links: string;
  text: string;
};

type Link = { label: string; url: URL };

const parseUrl = (href: string, base: string): undefined | URL => {
  if (href.trim() === '' || href.trimStart().startsWith('#')) return undefined;

  const url = URL.parse(href, base);

  if (url === null || !['http:', 'https:'].includes(url.protocol)) {
    return undefined;
  }

  const trackers = url.searchParams
    .keys()
    .filter((name) => TRACKING_REGEX.test(name))
    .toArray();

  for (const name of trackers) url.searchParams.delete(name);

  return url;
};

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const isDocument = ({ url }: Link): boolean =>
  DOCUMENT_REGEX.test(url.pathname);

// Discord does not mask a link whose label is an address.
const getLabel = (text: string, url: URL): string => {
  const path = url.pathname === '/' ? '' : decode(url.pathname);
  const label =
    text === '' || ADDRESS_REGEX.test(text) ? `${url.host}${path}` : text;

  return truncateString(label, MAX_LABEL_LENGTH);
};

const formatLink = ({ label, url }: Link): string =>
  hyperlink(escapeDiscordText(label), encodeLink(url.href));

const formatLinks = (links: Link[]): string => {
  const unique = new Map(links.map((link) => [link.url.href, link]));
  const lines: string[] = [];
  let length = 0;

  for (const link of unique.values()) {
    const fileName = decode(link.url.pathname.split('/').at(-1) ?? '');
    const line = isDocument(link)
      ? `📄 ${formatLink({
          label: truncateString(fileName, MAX_LABEL_LENGTH),
          url: link.url,
        })}`
      : `🔗 ${formatLink(link)}`;

    if (length + line.length >= MAX_LINKS_LENGTH) continue;

    lines.push(line);
    length += line.length + 1;
  }

  return lines.join('\n');
};

// Tables are unreadable as text and can list students by name, so only their
// links are kept.
const readContent = (
  html: string,
  base: string,
): { links: Link[]; text: string } => {
  const $ = cheerio.load(html.replaceAll(MARKER_REGEX, ''));
  const links: Link[] = [];

  $('a[href]').each((_, element) => {
    const url = parseUrl($(element).attr('href') ?? '', base);

    if (url === undefined) return;

    const label = $(element).text();
    const link = {
      label: getLabel(label.replaceAll(/\s+/gu, ' ').trim(), url),
      url,
    };

    if (label.trim() === '' && !isDocument(link)) return;

    const before = LEADING_SPACE_REGEX.test(label) ? ' ' : '';
    const after = TRAILING_SPACE_REGEX.test(label) ? ' ' : '';
    links.push(link);
    $(element).replaceWith(
      `${before}${LINK}${links.length - 1}${LINK}${after}`,
    );
  });
  $('script, style, table').replaceWith(BREAK);
  $('br').replaceWith(BREAK);
  $('li').prepend(ITEM);
  $(BLOCK_SELECTOR).before(BREAK).after(BREAK);

  const text = $('body')
    .text()
    // A paragraph inside a list item stays on its line.
    .replaceAll(ITEM_START_REGEX, () => ITEM)
    .split(BREAK)
    .map((line) => line.replaceAll(/\s+/gu, ' ').trim())
    .filter((line) => line.replaceAll(ITEM, '') !== '')
    .join('\n');

  return { links, text };
};

// Converts the HTML of a post to Discord text that keeps its lines and links.
export const formatHtmlContent = (html: string, base: string): HtmlContent => {
  const { links, text } = readContent(html, base);
  const shown = new Set<Link>();
  let formatted = '';
  let visibleLength = 0;

  // Splitting by the link marker leaves the index of a link at every odd place.
  for (const [place, part] of text.split(LINK_REGEX).entries()) {
    const link = place % 2 === 1 ? links[Number(part)] : undefined;
    const visible = link?.label ?? part;
    const remaining = MAX_VISIBLE_LENGTH - visibleLength;
    const next =
      link === undefined
        ? escapeDiscordText(part.slice(0, remaining)).replaceAll(ITEM, '- ')
        : formatLink(link);
    const isCut =
      visible.length > remaining ||
      formatted.length + next.length > MAX_TEXT_LENGTH;

    if (isCut) {
      // A link is shown whole or not at all.
      if (link === undefined) formatted += next;
      formatted = `${formatted.slice(0, MAX_TEXT_LENGTH).trimEnd()}...`;
      break;
    }

    if (link !== undefined) shown.add(link);
    formatted += next;
    visibleLength += visible.length;
  }

  return {
    links: formatLinks(
      links.filter((link) => isDocument(link) || !shown.has(link)),
    ),
    text: formatted,
  };
};
