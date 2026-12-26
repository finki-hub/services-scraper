import * as cheerio from 'cheerio';
import { hyperlink } from 'discord.js';

import {
  cutWords,
  encodeLink,
  escapeDiscordText,
  truncateString,
} from './components.js';

const MAX_VISIBLE_LENGTH = 500;
// Addresses count towards Discord's limit of 4,000 characters per message.
const MAX_TEXT_LENGTH = 1_500;
const MAX_LINKS_LENGTH = 800;
const MAX_LABEL_LENGTH = 80;
const BLOCK_SELECTOR =
  'article, aside, blockquote, dd, div, dl, dt, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, main, ol, p, pre, section, ul';
const DOCUMENT_REGEX = /\.(?:docx?|odt|pdf|pptx?|rar|xlsx?|zip)$/iu;
const TRACKING_REGEX = /^(?:fbclid|gclid|utm_[^=]+)(?:=|$)/u;
const WWW_REGEX = /^w{3}\./u;
const ADDRESS_REGEX = /https?:\/\/|\bw{3}\./iu;
// Symbols that mark links, line breaks and list items in the text.
const LINK = '␟';
const BREAK = '␤';
const ITEM = '␞';
// They are removed from the page first, also when written as entities.
const MARKER_REGEX = /[␞␟␤]|&#(?:x0*24(?:1e|1f|24)|0*92(?:46|47|52));?/giu;
const LINK_REGEX = /␟(?<index>\d+)␟/u;
const ITEM_START_REGEX = /␞[\s␞␤]+/gu;
const EMPTY_ITEM_REGEX = /(?:^|\n)-$/u;
const LINE_START_REGEX = /^(?:>|-#)/u;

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

  const parameters = url.search.slice(1).split('&');
  const kept = parameters.filter(
    (parameter) => !TRACKING_REGEX.test(parameter),
  );

  // The rest of the query stays exactly as written.
  if (kept.length < parameters.length) url.search = kept.join('&');

  return url;
};

const collapse = (text: string): string =>
  text.replaceAll(/[\s␤]+/gu, ' ').trim();

const decode = (text: string): string => {
  try {
    return collapse(decodeURIComponent(text));
  } catch {
    return text;
  }
};

// What separates a link from the text around it.
const getEdges = (content: string): { after: string; before: string } => {
  const lines = content.split(BREAK);
  const first = lines.at(0) ?? '';
  const last = lines.at(-1) ?? '';

  return {
    after:
      lines.length > 1 && last.trim() === ''
        ? BREAK
        : last.slice(last.trimEnd().length),
    before:
      lines.length > 1 && first.trim() === ''
        ? BREAK
        : first.slice(0, first.length - first.trimStart().length),
  };
};

const isDocument = ({ url }: Link): boolean =>
  DOCUMENT_REGEX.test(url.pathname);

// Discord does not mask a link whose label is an address.
const getLabel = (text: string, url: URL): string => {
  const path = url.pathname === '/' ? '' : decode(url.pathname);
  return text === '' || ADDRESS_REGEX.test(text)
    ? `${url.host.replace(WWW_REGEX, '')}${path}`
    : text;
};

const formatLink = ({ label, url }: Link): string =>
  hyperlink(escapeDiscordText(label), encodeLink(url.href));

const formatLinks = (links: Link[]): string => {
  const listed = new Set<string>();
  const lines: string[] = [];
  let length = 0;

  for (const link of links) {
    if (listed.has(link.url.href)) continue;

    listed.add(link.url.href);
    const fileName = decode(link.url.pathname.split('/').at(-1) ?? '');
    const line = isDocument(link)
      ? `📄 ${formatLink({
          label: truncateString(fileName, MAX_LABEL_LENGTH),
          url: link.url,
        })}`
      : `🔗 ${formatLink({
          label: truncateString(link.label, MAX_LABEL_LENGTH),
          url: link.url,
        })}`;

    if (length + line.length >= MAX_LINKS_LENGTH) continue;

    lines.push(line);
    length += line.length + 1;
  }

  return lines.join('\n');
};

const readContent = (
  html: string,
  base: string,
): { links: Link[]; tableLinks: Link[]; text: string } => {
  // This parser keeps the text of a malformed table inside it, while the
  // standard one moves it out.
  const $ = cheerio.load(html.replaceAll(MARKER_REGEX, ''), {
    xml: { decodeEntities: true, xmlMode: false },
  });
  const links: Link[] = [];
  const tableLinks: Link[] = [];

  // Tables are unreadable as text and can list students by name, so only the
  // addresses of their links are kept.
  $('table a[href]').each((_, element) => {
    const url = parseUrl($(element).attr('href') ?? '', base);

    if (url !== undefined) tableLinks.push({ label: getLabel('', url), url });
  });
  $('script, style, table, br').replaceWith(BREAK);
  $(BLOCK_SELECTOR).prepend(BREAK).append(BREAK).before(BREAK).after(BREAK);

  $('a[href]').each((_, element) => {
    const url = parseUrl($(element).attr('href') ?? '', base);

    if (url === undefined) return;

    const content = $(element).text();
    const label = collapse(content);
    const link = { label: getLabel(label, url), url };

    if (label === '' && !isDocument(link)) return;

    const { after, before } = getEdges(content);
    const marker = `${LINK}${links.length}${LINK}`;
    links.push(link);
    $(element).replaceWith(`${before}${marker}${after}`);
  });

  $('li')
    .filter((_, element) => collapse($(element).text()) === '')
    .remove();
  $('li').prepend(ITEM).before(BREAK).after(BREAK);

  const text = $.root()
    .text()
    // A paragraph inside a list item stays on its line.
    .replaceAll(ITEM_START_REGEX, () => ITEM)
    .split(BREAK)
    .map((line) => collapse(line))
    .filter((line) => line !== '')
    .join('\n');

  return { links, tableLinks, text };
};

const formatLine = (line: string): string => {
  const isItem = line.startsWith(ITEM);
  const text = escapeDiscordText(
    isItem ? line.slice(ITEM.length) : line,
  ).replace(LINE_START_REGEX, String.raw`\$&`);

  return isItem ? `- ${text}` : text;
};

const formatLines = (text: string): string =>
  text
    .split('\n')
    .map((line) => formatLine(line))
    .join('\n');

const formatPart = (text: string, link: Link | undefined): string =>
  link === undefined ? formatLines(text) : formatLink(link);

const formatText = (
  text: string,
  links: Link[],
): { formatted: string; shown: Set<string> } => {
  const shown = new Set<string>();
  let formatted = '';
  let visibleLength = 0;

  // Splitting by the link marker leaves the index of a link at every odd place.
  for (const [place, part] of text.split(LINK_REGEX).entries()) {
    const link = place % 2 === 1 ? links[Number(part)] : undefined;
    const visible = link?.label ?? part;
    const remaining = MAX_VISIBLE_LENGTH - visibleLength;
    const next = formatPart(cutWords(part, remaining), link);
    const isTooLong = formatted.length + next.length > MAX_TEXT_LENGTH;

    if (isTooLong || visible.length > remaining) {
      // A link is shown whole or not at all.
      if (link === undefined && !isTooLong) formatted += next;

      // A list item without text would leave only its bullet.
      const trimmed = formatted.trimEnd().replace(EMPTY_ITEM_REGEX, '');

      return { formatted: trimmed === '' ? '' : `${trimmed}...`, shown };
    }

    if (link !== undefined) shown.add(link.url.href);
    formatted += next;
    visibleLength += visible.length;
  }

  return { formatted, shown };
};

// Converts the HTML of a post to Discord text that keeps its lines and links.
export const formatHtmlContent = (html: string, base: string): HtmlContent => {
  const { links, tableLinks, text } = readContent(html, base);
  const { formatted, shown } = formatText(text, links);
  const allLinks = [...links, ...tableLinks];

  // Documents come first, so that other links cannot push them out.
  return {
    links: formatLinks([
      ...allLinks.filter((link) => isDocument(link)),
      ...allLinks.filter(
        (link) => !isDocument(link) && !shown.has(link.url.href),
      ),
    ]),
    text: formatted,
  };
};
