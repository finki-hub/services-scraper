import {
  bold,
  escapeMarkdown,
  roleMention,
  TextDisplayBuilder,
} from 'discord.js';

const MAX_SECTIONS_LENGTH = 3_000;

export const createMentionComponent = (roleId: string) =>
  new TextDisplayBuilder().setContent(roleMention(roleId));

export const cutText = (text: string, length: number): string => {
  const cut = text.slice(0, length);

  // An emoji takes two characters, which must not be separated.
  return cut.isWellFormed() ? cut : cut.slice(0, -1);
};

export const truncateString = (str: string, maxLength = 500): string =>
  str.length > maxLength ? `${cutText(str, maxLength - 3)}...` : str;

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

export const escapeDiscordText = (text: string): string =>
  escapeMarkdown(
    text
      .replaceAll('\\', '＼')
      .replaceAll('[', '［')
      .replaceAll(']', '］')
      .replaceAll('(', '（')
      .replaceAll(')', '）'),
    {
      bulletedList: true,
      heading: true,
      maskedLink: true,
      numberedList: true,
    },
  ).replaceAll(MENTION_REGEX, '@\u{200B}');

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
