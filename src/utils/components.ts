import { escapeMarkdown, roleMention, TextDisplayBuilder } from 'discord.js';

export const createMentionComponent = (roleId: string) =>
  new TextDisplayBuilder().setContent(roleMention(roleId));

export const truncateString = (str: string, maxLength = 500): string =>
  str.length > maxLength ? `${str.slice(0, maxLength - 3)}...` : str;

// Matches only the @ of a Discord mention, so email addresses stay copyable.
const MENTION_REGEX = /(?<=<)@|@(?=everyone|here)/gu;

export const escapeDiscordText = (text: string): string =>
  escapeMarkdown(
    text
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
