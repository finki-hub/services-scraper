import {
  bold,
  ContainerBuilder,
  heading,
  HeadingLevel,
  hyperlink,
  strikethrough,
} from 'discord.js';

import {
  escapeDiscordText,
  escapeLinkText,
  formatSections,
  truncateString,
} from './components.js';
import { type PlainContent, readPlainContent } from './html-content.js';

const CONTEXT_WORDS = 8;
const MAX_CHANGE_LENGTH = 300;
const MAX_TITLE_LENGTH = 300;
const MIN_SIMILARITY = 0.5;
const KEY_COLLATOR = new Intl.Collator('mk');
const WHITESPACE_REGEX = /\s+/gu;

export type ContentChange = {
  // Identifies the current version.
  fingerprint: string;
  // Labelled lists of what changed, which can be empty.
  sections: Array<[label: string, entries: string[]]>;
};

export type SavedContent = {
  // Such as the date and place of an event, which are not in its text.
  facts?: string | undefined;
  html: string;
  title: string;
};

type LinePair = { current: string; previous: string };

const withoutSpaces = (text: string): string =>
  text.replaceAll(WHITESPACE_REGEX, '');

const getFingerprint = (
  { facts = '', title }: SavedContent,
  content: PlainContent,
): string =>
  JSON.stringify([
    withoutSpaces(facts),
    withoutSpaces(title),
    withoutSpaces(content.lines.join('')),
    content.links.keys().toArray().toSorted(KEY_COLLATOR.compare),
  ]);

// Removes the lines that are in both lists, regardless of their order.
const getMissingLines = (lines: string[], others: string[]): string[] => {
  const counts = new Map<string, number>();

  for (const line of others) {
    const key = withoutSpaces(line);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return lines.filter((line) => {
    const key = withoutSpaces(line);
    const count = counts.get(key) ?? 0;
    counts.set(key, count - 1);

    return count <= 0;
  });
};

const getSimilarity = (left: string, right: string): number => {
  const leftWords = new Set(left.split(' '));
  const rightWords = new Set(right.split(' '));

  return (
    (2 * leftWords.intersection(rightWords).size) /
    (leftWords.size + rightWords.size)
  );
};

// Finds which removed line became which added one.
const pairLines = (
  removed: string[],
  added: string[],
): { added: string[]; pairs: LinePair[]; removed: string[] } => {
  const remaining = [...added];
  const pairs: LinePair[] = [];
  const unpaired: string[] = [];

  for (const previous of removed) {
    const similarities = remaining.map((line) => getSimilarity(previous, line));
    const best = Math.max(0, ...similarities);
    const [current] =
      best >= MIN_SIMILARITY
        ? remaining.splice(similarities.indexOf(best), 1)
        : [];

    if (current === undefined) unpaired.push(previous);
    else pairs.push({ current, previous });
  }

  return { added: remaining, pairs, removed: unpaired };
};

const toItem = (text: string): string => `- ${text}`;

const formatText = (text: string): string =>
  escapeDiscordText(truncateString(text, MAX_CHANGE_LENGTH));

const countCommonWords = (left: string[], right: string[]): number => {
  const index = left.findIndex((word, place) => word !== right[place]);

  return index === -1 ? left.length : index;
};

// Shows the changed words with a few of the words around them.
const formatPair = ({ current, previous }: LinePair): string => {
  const oldWords = previous.split(' ');
  const newWords = current.split(' ');
  const start = countCommonWords(oldWords, newWords);
  const end = countCommonWords(
    oldWords.slice(start).toReversed(),
    newWords.slice(start).toReversed(),
  );
  const oldText = oldWords.slice(start, oldWords.length - end).join(' ');
  const newText = newWords.slice(start, newWords.length - end).join(' ');
  const before = newWords.slice(0, start);
  const after = newWords.slice(newWords.length - end);

  return [
    before.length > CONTEXT_WORDS ? '...' : '',
    formatText(before.slice(-CONTEXT_WORDS).join(' ')),
    oldText === '' ? '' : strikethrough(formatText(oldText)),
    newText === '' ? '' : bold(formatText(newText)),
    formatText(after.slice(0, CONTEXT_WORDS).join(' ')),
    after.length > CONTEXT_WORDS ? '...' : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
};

const getMissingLinks = (
  links: ReadonlyMap<string, string>,
  others: ReadonlyMap<string, string>,
): string[] =>
  links
    .entries()
    .filter(([key]) => !others.has(key))
    .map(([, link]) => link)
    .toArray();

/**
 * Compares two versions of a post. Both are read from their HTML at the same
 * time, so changes to how posts are read cannot look like edits.
 *
 * @param previous - The version that was announced.
 * @param current - The version that is on the site.
 * @param options - How to read and show them.
 * @param options.base - The address of the post.
 * @param options.factsLabel - What changed when the facts did.
 * @returns What changed, or undefined if only spaces or formatting did.
 */
export const getContentChange = (
  previous: SavedContent,
  current: SavedContent,
  { base, factsLabel }: { base: string; factsLabel: string },
): ContentChange | undefined => {
  const oldContent = readPlainContent(previous.html, base, previous.title);
  const newContent = readPlainContent(current.html, base, current.title);
  // Facts that were not known before are not an edit.
  const oldFacts = previous.facts ?? current.facts ?? '';
  const newFacts = current.facts ?? oldFacts;
  const fingerprint = getFingerprint(
    { ...current, facts: newFacts },
    newContent,
  );

  if (
    fingerprint === getFingerprint({ ...previous, facts: oldFacts }, oldContent)
  ) {
    return undefined;
  }

  const hasNewText =
    withoutSpaces(oldContent.lines.join('')) !==
    withoutSpaces(newContent.lines.join(''));
  const { added, pairs, removed } = hasNewText
    ? pairLines(
        getMissingLines(oldContent.lines, newContent.lines),
        getMissingLines(newContent.lines, oldContent.lines),
      )
    : { added: [], pairs: [], removed: [] };
  const titles =
    withoutSpaces(previous.title) === withoutSpaces(current.title)
      ? []
      : [{ current: current.title, previous: previous.title }];

  const facts =
    withoutSpaces(oldFacts) === withoutSpaces(newFacts)
      ? []
      : [{ current: newFacts, previous: oldFacts }];

  return {
    fingerprint,
    sections: [
      ['Изменет наслов', titles.map((pair) => toItem(formatPair(pair)))],
      [factsLabel, facts.map((pair) => toItem(formatPair(pair)))],
      ['Изменет текст', pairs.map((pair) => toItem(formatPair(pair)))],
      ['Додаден текст', added.map((line) => toItem(formatText(line)))],
      [
        'Отстранет текст',
        removed.map((line) => toItem(strikethrough(formatText(line)))),
      ],
      ['Додадени линкови', getMissingLinks(newContent.links, oldContent.links)],
      [
        'Отстранети линкови',
        getMissingLinks(oldContent.links, newContent.links),
      ],
    ],
  };
};

export const createContentChangeComponent = (
  title: string,
  link: string,
  {
    facts,
    sections,
  }: Pick<ContentChange, 'sections'> & {
    // Lines about the current version, shown under the title.
    facts: string[];
  },
): ContainerBuilder =>
  new ContainerBuilder().addTextDisplayComponents(
    (display) =>
      display.setContent(
        [
          heading(
            hyperlink(
              escapeLinkText(truncateString(title, MAX_TITLE_LENGTH)),
              link,
            ),
            HeadingLevel.Three,
          ),
          '-# Објавата е изменета',
          ...facts,
        ].join('\n'),
      ),
    (display) => display.setContent(formatSections(sections)),
  );
