import * as cheerio from 'cheerio';
import { hyperlink } from 'discord.js';

import {
  cutWords,
  encodeLink,
  escapeDiscordText,
  escapeLinkText,
  truncateString,
} from './components.js';

const DEFAULT_MAX_LENGTH = 500;
// Addresses are not visible, but count towards Discord's limit of 4,000
// characters per message.
const MAX_ADDRESSES_LENGTH = 1_000;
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
const LINKS_REGEX = /␟(?<index>\d+)␟/gu;
const ITEM_START_REGEX = /␞[\s␞␤]+/gu;
const EMPTY_ITEM_REGEX = /(?:^|\n)-$/u;
// Says nothing about the document it links to.
const VAGUE_LABEL_REGEX =
  /^(?:here|link|кликнете тука|линк|линкот|овде|следниот линк|тука)$/iu;
const TITLE_END_REGEX = /[!.:]$/u;
const LINE_START_REGEX = /^(?:>|-#)/u;

export type HtmlContent = {
  // Links that are missing from the text, or that it does not describe.
  links: string;
  text: string;
};

type HtmlContentOptions = {
  // How much of the text is shown.
  maxLength?: number;
  // The address of the whole post, for text that is cut.
  moreUrl?: string | undefined;
  // The title of the post, which its text may repeat.
  title?: string;
};

type Link = { isPlain?: boolean; label: string; url: URL };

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
  hyperlink(escapeLinkText(label), encodeLink(url.href));

const formatListedLink = (link: Link): string => {
  if (isDocument(link)) {
    const fileName = decode(link.url.pathname.split('/').at(-1) ?? '');

    return `📄 ${formatLink({
      label: truncateString(fileName, MAX_LABEL_LENGTH),
      url: link.url,
    })}`;
  }

  const label = VAGUE_LABEL_REGEX.test(link.label)
    ? getLabel('', link.url)
    : link.label;

  return `🔗 ${formatLink({
    label: truncateString(label, MAX_LABEL_LENGTH),
    url: link.url,
  })}`;
};

const formatLinks = (links: Link[]): string => {
  const listed = new Set<string>();
  const lines: string[] = [];
  let length = 0;

  for (const link of links) {
    if (listed.has(link.url.href)) continue;

    listed.add(link.url.href);
    const line = formatListedLink(link);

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

const formatPart = (text: string, link: Link | undefined): string => {
  if (link === undefined) return formatLines(text);

  return link.isPlain === true
    ? escapeDiscordText(link.label)
    : formatLink(link);
};

const normalizeTitle = (title: string): string =>
  collapse(title).replace(TITLE_END_REGEX, '').toLowerCase();

const removeTitle = (text: string, title: string): string => {
  const [firstLine = '', ...lines] = text.split('\n');

  return title !== '' && normalizeTitle(firstLine) === normalizeTitle(title)
    ? lines.join('\n')
    : text;
};

const formatText = (
  text: string,
  links: Link[],
  { maxLength = DEFAULT_MAX_LENGTH, moreUrl }: HtmlContentOptions,
): { formatted: string; shown: Set<string> } => {
  const shown = new Set<string>();
  const ending =
    moreUrl === undefined
      ? '...'
      : `... ${hyperlink('Прочитај повеќе', encodeLink(moreUrl))}`;
  let formatted = '';
  let visibleLength = 0;

  // Splitting by the link marker leaves the index of a link at every odd place.
  for (const [place, part] of text.split(LINK_REGEX).entries()) {
    const link = place % 2 === 1 ? links[Number(part)] : undefined;
    const visible = link?.label ?? part;
    const remaining = maxLength - visibleLength;
    const next = formatPart(cutWords(part, remaining), link);
    const isTooLong =
      formatted.length + next.length > maxLength + MAX_ADDRESSES_LENGTH;

    if (isTooLong || visible.length > remaining) {
      // A link is shown whole or not at all.
      if (link === undefined && !isTooLong) formatted += next;

      // A list item without text would leave only its bullet.
      const trimmed = formatted.trimEnd().replace(EMPTY_ITEM_REGEX, '');

      return { formatted: trimmed === '' ? '' : `${trimmed}${ending}`, shown };
    }

    if (link !== undefined) shown.add(link.url.href);
    formatted += next;
    visibleLength += visible.length;
  }

  return { formatted, shown };
};

// Documents whose file name says more than their label in the text.
const findVagueDocuments = (links: Link[]): Link[] => {
  const described = new Set(
    links
      .filter(({ label }) => !VAGUE_LABEL_REGEX.test(label))
      .map(({ url }) => url.href),
  );

  return links.filter(
    (link) => isDocument(link) && !described.has(link.url.href),
  );
};

export type PlainContent = {
  lines: string[];
  // Formatted links by their address, without its protocol.
  links: ReadonlyMap<string, string>;
};

// Reads the text and links of a post, for comparing two versions of it.
export const readPlainContent = (
  html: string,
  base: string,
  title: string,
): PlainContent => {
  const { links, tableLinks, text } = readContent(html, base);
  const linksByAddress = new Map<string, string>();

  for (const link of [...links, ...tableLinks]) {
    const { hash, host, pathname, search } = link.url;
    const address = [host.replace(WWW_REGEX, ''), pathname, search, hash].join(
      '',
    );

    // The first of several links to an address has the best label.
    if (!linksByAddress.has(address)) {
      linksByAddress.set(address, formatListedLink(link));
    }
  }

  const plainText = text
    .replaceAll(
      LINKS_REGEX,
      (_, index: string) => links[Number(index)]?.label ?? '',
    )
    .replaceAll(ITEM, '');

  return {
    lines: removeTitle(plainText, title)
      .split('\n')
      .filter((line) => line !== ''),
    links: linksByAddress,
  };
};

// Converts the HTML of a post to Discord text that keeps its lines and links.
export const formatHtmlContent = (
  html: string,
  base: string,
  options: HtmlContentOptions = {},
): HtmlContent => {
  const { links, tableLinks, text } = readContent(html, base);
  const vague = findVagueDocuments(links);
  // They come first, so that other links cannot push them out.
  const vagueList = formatLinks(vague);

  for (const link of vague) {
    link.isPlain = vagueList.includes(`(${encodeLink(link.url.href)})`);
  }

  const { formatted, shown } = formatText(
    removeTitle(text, options.title ?? ''),
    links,
    options,
  );
  const missing = [...links, ...tableLinks].filter(
    ({ url }) => !shown.has(url.href),
  );

  return {
    links: formatLinks([
      ...vague.filter(({ isPlain }) => isPlain),
      ...missing.filter((link) => isDocument(link)),
      ...missing.filter((link) => !isDocument(link)),
    ]),
    text: formatted,
  };
};
