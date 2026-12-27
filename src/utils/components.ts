import {
  bold,
  escapeMarkdown,
  roleMention,
  TextDisplayBuilder,
} from 'discord.js';

const MAX_SECTIONS_LENGTH = 3_000;
const MAX_WORD_LENGTH = 40;
const LAST_WORD_REGEX = /\s\S*$/u;
const WHITESPACE_REGEX = /\s/u;

export const createMentionComponent = (roleId: string) =>
  new TextDisplayBuilder().setContent(roleMention(roleId));

export const cutText = (text: string, length: number): string => {
  const cut = text.slice(0, length);

  // An emoji takes two characters, which must not be separated.
  return cut.isWellFormed() ? cut : cut.slice(0, -1);
};

// Cuts between words, unless a word is too long for that.
export const cutWords = (text: string, length: number): string => {
  if (text.length <= length) return text;

  const cut = cutText(text, length);
  const end = cut.search(LAST_WORD_REGEX);
  const isWhole = WHITESPACE_REGEX.test(text.charAt(cut.length));

  return isWhole || end <= 0 || cut.length - end > MAX_WORD_LENGTH
    ? cut
    : cut.slice(0, end);
};

export const truncateString = (str: string, maxLength = 500): string =>
  str.length > maxLength ? `${cutWords(str, maxLength - 3).trimEnd()}...` : str;

// Brackets and backslashes in an address would break a masked link.
export const encodeLink = (url: string): string =>
  url
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('[', '%5B')
    .replaceAll(']', '%5D')
    .replaceAll('\\', '%5C');

// Matches only the @ of a Discord mention, so email addresses stay copyable.
const MENTION_REGEX = /(?<=<)@|@(?=everyone|here)/gu;

// A masked link needs square brackets, so round ones are harmless.
export const escapeDiscordText = (text: string): string =>
  escapeMarkdown(
    text.replaceAll('\\', '＼').replaceAll('[', '［').replaceAll(']', '］'),
    {
      bulletedList: true,
      heading: true,
      maskedLink: true,
      numberedList: true,
    },
  ).replaceAll(MENTION_REGEX, '@\u{200B}');

// Discord shows backslashes in the text of a link instead of using them to
// escape, so symbols that would format it are replaced with similar ones.
// Underscores between Latin letters or digits do not format anything.
const LINK_TEXT_REGEX =
  /[*[\\\]`]|~{2,}|\|{2,}|(?<![\dA-Za-z])_|_(?![\dA-Za-z])/gu;
const LINK_TEXT_SYMBOLS: Readonly<Record<string, string>> = {
  '*': '∗',
  '[': '［',
  '\\': '＼',
  ']': '］',
  _: 'ˍ',
  '`': 'ˋ',
  '|': '∣',
  '~': '∼',
};

export const escapeLinkText = (text: string): string =>
  text
    .replaceAll(LINK_TEXT_REGEX, (symbols) =>
      (LINK_TEXT_SYMBOLS[symbols.charAt(0)] ?? '').repeat(symbols.length),
    )
    .replaceAll(MENTION_REGEX, '@\u{200B}');

// Labelled lists that fit in one message; the rest is only counted.
export const formatSections = (
  sections: ReadonlyArray<readonly [label: string, entries: string[]]>,
): string => {
  const lines: string[] = [];
  let length = 0;
  let hiddenCount = 0;

  for (const [label, entries] of sections) {
    let isLabelled = false;

    for (const entry of entries) {
      const next = isLabelled ? [entry] : [bold(label), entry];
      const nextLength = next.join('\n').length + 1;

      if (hiddenCount > 0 || length + nextLength > MAX_SECTIONS_LENGTH) {
        hiddenCount += 1;
      } else {
        lines.push(...next);
        length += nextLength;
        isLabelled = true;
      }
    }
  }

  if (hiddenCount > 0) lines.push(`+ уште ${hiddenCount} промени`);

  return lines.join('\n');
};
