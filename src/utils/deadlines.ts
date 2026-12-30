import { strikethrough } from 'discord.js';

import { formatCountdown, formatDay } from './calendar.js';

const MONTHS = [
  'јануари',
  'февруари',
  'март',
  'април',
  'мај',
  'јуни',
  'јули',
  'август',
  'септември',
  'октомври',
  'ноември',
  'декември',
];
const ENGLISH_MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

const WEEKDAYS = new Set([
  'вторник',
  'недела',
  'петок',
  'понеделник',
  'сабота',
  'среда',
  'четврток',
]);
// The words next to a date, where its weekday can be.
const WORD_BEFORE_REGEX = /(?<word>\p{Letter}{1,20})[ ,(]{1,3}$/u;
const WORD_AFTER_REGEX = /^(?: година)?[ ,(]{1,3}(?<word>\p{Letter}+)/u;

const SENTENCE_REGEX =
  /(?<=[!?]|(?:\p{Letter}|(?<!\d)20\d{2})\.)\s+(?=\p{Uppercase_Letter})/u;
// A deadline by itself, unlike the "рок" that is a period for enrolment.
const DEADLINE_REGEX =
  /(?<!\p{Letter})(?:кра(?:ен|јниот) рок|рок(?:от)?(?=:| за (?:апли|достав|испра|поднес|пополн|пријав)))(?!\p{Letter})/giu;
// "The deadline for" something, whatever it is, up to its date.
const NAMED_DEADLINE_REGEX =
  /(?<!\p{Letter})рокот за (?=(?!жалб|забелешк|објав|приговор)[^,:;]{1,90} (?:до|со|е) \D{0,15}\d)/giu;
const ENGLISH_DEADLINE_REGEX = /\bdeadline(?=:| for [a-z ]{1,40} is \d)/giu;
const LAST_DAY_REGEX = /(?<!\p{Letter})(?:најдоцна до|заклучно со)(?= )/giu;
// The start of a period for doing something, up to its last day.
const PERIOD_REGEX =
  /(?<!\p{Letter})од \d{1,2}[\d\p{Letter} .]{0,25}(?:до |[-–] ?)(?=(?:\p{Letter}+, ?)?\d)/giu;
const EXTENSION_REGEX =
  /(?<!\p{Letter})(?:отворен[ао]?|продолжен[ао]?|се одвива|се продолжува) до (?=(?:\p{Letter}+, ?)?\d)/giu;
const PERIOD_ACTION_REGEX =
  /(?<!\p{Letter})(?:аплиц|достав|завер(?:ка|ув)|запишув|поднес|пријав(?:ат(?!\p{Letter})|ув)|упис(?:от)?(?!\p{Letter}))/iu;
// What a date is for when the sentence names no action.
const SUBJECT_REGEX =
  /(?<!\p{Letter})(?:конкурсот|повикот|рокот за|формата)(?!\p{Letter})/iu;
// What else has a period, which can be in the same sentence.
const ACTIVITY_REGEX =
  /(?<!\p{Letter})(?:курс|настава|обук|пракс|работилниц)/iu;
// The end of an ordinal number, like in "20-ти септември".
const ORDINAL_REGEX = /(?<=\d)-?[вмт]и(?= )/gu;
// What a last day has to be for.
const ACTION_REGEX =
  /(?<!\p{Letter})(?:аплицира|достав|заверка|испрат|поднес|пополн|пријав(?:ат|и|ува{2}т)(?!\p{Letter})|упис(?:от)?(?!\p{Letter}))/iu;
const OBJECTION_REGEX = /жалб|забелешк|приговор/iu;
const DATE_REGEX =
  /^\D{0,100}(?<day>\d{1,2})(?:\. ?(?<month>\d{1,2})\. ?| (?<name>\p{Letter}+) )(?<year>20\d{2})(?!\d)/u;
const ENGLISH_DATE_REGEX =
  /^: ?(?<name>[a-z]+) (?<day>\d{1,2}), (?<year>20\d{2})(?!\d)/iu;
// The time has to be the end of the day's hours, not their start.
const TIME_REGEX =
  /^(?:(?! од )[^\d.]){0,25}(?<hour>\d{1,2}):(?<minute>\d{2})(?!\d| ?(?:до|[-–]))/iu;

// The date is the first day of a period, whose last day can follow.
const START_REGEX = /(?<!\p{Letter})од \d$/iu;
// Another part of the sentence can have the last day for something else.
const END_REGEX =
  /^(?:(?! а )[^\d,;]){0,30}?(?:(?<!\p{Letter})до|[-–]) ?(?=\d)/iu;

type Deadline = {
  date: string;
  time: string | undefined;
  // The weekday that the text gives for the date.
  weekday: string | undefined;
};

const findWeekday = (before: string, after: string): string | undefined =>
  [WORD_BEFORE_REGEX.exec(before), WORD_AFTER_REGEX.exec(after)]
    .map((match) => match?.groups?.['word']?.toLowerCase() ?? '')
    .find((word) => WEEKDAYS.has(word));

const parseDeadline = (text: string): Deadline | undefined => {
  const match = DATE_REGEX.exec(text) ?? ENGLISH_DATE_REGEX.exec(text);

  if (match?.groups === undefined) return undefined;

  const { day = '', month, name = '', year } = match.groups;
  const rest = text.slice(match[0].length);

  if (START_REGEX.test(match[0].slice(0, match[0].indexOf(day) + 1))) {
    const end = END_REGEX.exec(rest);

    return end === null ? undefined : parseDeadline(rest.slice(end[0].length));
  }

  const monthName = name.toLowerCase();
  const monthNumber =
    month ??
    Math.max(MONTHS.indexOf(monthName), ENGLISH_MONTHS.indexOf(monthName)) + 1;
  const time = TIME_REGEX.exec(rest)?.groups;

  return {
    date: `${year}-${String(monthNumber).padStart(2, '0')}-${day.padStart(2, '0')}`,
    time: time && `${time['hour']?.padStart(2, '0')}:${time['minute']}`,
    weekday: findWeekday(match[0].slice(0, match[0].indexOf(day)), rest),
  };
};

const findAfter = (sentence: string, regex: RegExp): Deadline[] =>
  sentence
    .matchAll(regex)
    .map(({ 0: phrase, index }) =>
      parseDeadline(sentence.slice(index + phrase.length)),
    )
    .filter((deadline) => deadline !== undefined)
    .toArray();

// A wrong deadline is worse than none, so there is none when the text has
// several, or when it is unclear what one is for.
const findDeadline = (
  lines: string[],
  published: string,
): undefined | { countdown: string; day: string } => {
  const sentences = lines.flatMap((line) =>
    line.replaceAll(ORDINAL_REGEX, '').split(SENTENCE_REGEX),
  );
  const lastDays = sentences.flatMap((sentence) =>
    findAfter(sentence, LAST_DAY_REGEX).map((deadline) => ({
      deadline,
      isClear:
        (ACTION_REGEX.test(sentence) || SUBJECT_REGEX.test(sentence)) &&
        !OBJECTION_REGEX.test(sentence),
      isObjection: OBJECTION_REGEX.test(sentence),
    })),
  );
  const explicit = sentences.flatMap((sentence) => [
    ...findAfter(sentence, DEADLINE_REGEX),
    ...findAfter(sentence, NAMED_DEADLINE_REGEX),
    ...findAfter(sentence, ENGLISH_DEADLINE_REGEX),
  ]);
  const periods = sentences.flatMap((sentence) =>
    (PERIOD_ACTION_REGEX.test(sentence) || SUBJECT_REGEX.test(sentence)) &&
    !ACTIVITY_REGEX.test(sentence) &&
    !OBJECTION_REGEX.test(sentence)
      ? [
          ...findAfter(sentence, PERIOD_REGEX),
          ...findAfter(sentence, EXTENSION_REGEX),
        ]
      : [],
  );
  // Periods count only when nothing is called a deadline. A last day for
  // something else does not make them unclear.
  const isPeriod =
    periods.length > 0 &&
    explicit.length === 0 &&
    lastDays.every(({ isClear, isObjection }) => !isClear && !isObjection);
  const deadlines = isPeriod
    ? periods
    : [...explicit, ...lastDays.map(({ deadline }) => deadline)];
  const [date, ...otherDates] = new Set(deadlines.map((item) => item.date));

  if (
    date === undefined ||
    otherDates.length > 0 ||
    date < published ||
    (!isPeriod && lastDays.some(({ isClear }) => !isClear))
  ) {
    return undefined;
  }

  const times = new Set(deadlines.flatMap((item) => item.time ?? []));
  const [time] = times.size === 1 ? times : [];
  const countdown = formatCountdown(date, time ?? '23:59');

  // The date or time does not exist.
  if (countdown === undefined) return undefined;

  const weekdays = deadlines.flatMap((item) => item.weekday ?? []);

  // The date or its weekday is wrong.
  if (weekdays.some((weekday) => !formatDay(date).startsWith(weekday))) {
    return undefined;
  }

  const day = [formatDay(date), time].filter((part) => part !== undefined);

  return { countdown, day: day.join(', ') };
};

/**
 * Finds the deadline of a post.
 *
 * @param lines - The text of the post.
 * @param published - The ISO date when it was published.
 * @param previousLines - The text before the post was edited, if it was.
 * @returns The line that shows the deadline, if there is one.
 */
export const formatDeadline = (
  lines: string[],
  published: string,
  previousLines: string[] = [],
): string | undefined => {
  const deadline = findDeadline(lines, published);

  if (deadline === undefined) return undefined;

  const previous = findDeadline(previousLines, published);
  const change =
    previous === undefined || previous.day === deadline.day
      ? ''
      : `${strikethrough(previous.day)} → `;

  return `⏰ Рок: ${change}${deadline.day} (${deadline.countdown})`;
};
