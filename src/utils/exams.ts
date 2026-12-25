import {
  bold,
  ContainerBuilder,
  escapeMarkdown,
  heading,
  HeadingLevel,
  hyperlink,
} from 'discord.js';

import type { Exam } from './exam-spreadsheet.js';

import { escapeDiscordText, truncateString } from './components.js';

export type ExamDiff = {
  added: Exam[];
  changed: ExamChange[];
  removed: Exam[];
};

// The slots of one subject that is still in the spreadsheet.
type ExamChange = { added: Exam[]; isUnplaced: boolean; removed: Exam[] };

const MAX_CHANGES_LENGTH = 3_000;
const MAX_ROOMS_LENGTH = 120;
const MAX_SUBJECT_LENGTH = 100;
const MAX_TITLE_LENGTH = 200;
const MAX_WHEN_LENGTH = 60;

const toKey = ({ date, rooms, subject, time }: Exam): string =>
  JSON.stringify([subject, date, time, rooms]);

export const diffExams = (
  previous: Exam[],
  current: Exam[],
  unplaced: string[] = [],
): ExamDiff => {
  const previousSubjects = new Set(previous.map(({ subject }) => subject));
  const currentSubjects = new Set(current.map(({ subject }) => subject));
  const previousKeys = new Set(previous.map(toKey));
  const currentKeys = new Set(current.map(toKey));
  const added = Map.groupBy(
    current.filter((exam) => !previousKeys.has(toKey(exam))),
    ({ subject }) => subject,
  );
  const removed = Map.groupBy(
    previous.filter((exam) => !currentKeys.has(toKey(exam))),
    ({ subject }) => subject,
  );
  const diff: ExamDiff = { added: [], changed: [], removed: [] };

  const subjects = new Set([...added.keys(), ...removed.keys()]);

  for (const subject of subjects) {
    const addedExams = added.get(subject) ?? [];
    const removedExams = removed.get(subject) ?? [];
    const isUnplaced =
      !currentSubjects.has(subject) && unplaced.includes(subject);

    if (!previousSubjects.has(subject)) {
      diff.added.push(...addedExams);
    } else if (isUnplaced || currentSubjects.has(subject)) {
      diff.changed.push({
        added: addedExams,
        isUnplaced,
        removed: removedExams,
      });
    } else {
      diff.removed.push(...removedExams);
    }
  }

  return diff;
};

const formatText = (text: string, maxLength: number): string =>
  truncateString(escapeMarkdown(text, { maskedLink: true }), maxLength);

const formatSubject = ({ subject }: Exam): string =>
  bold(formatText(subject, MAX_SUBJECT_LENGTH));

const formatWhen = ({ date, time }: Exam): string =>
  formatText(time === '' ? date : `${date}, ${time}`, MAX_WHEN_LENGTH);

const formatSlot = (exam: Exam): string => {
  const rooms =
    exam.rooms.length === 0
      ? ''
      : `, ${formatText(exam.rooms.join(', '), MAX_ROOMS_LENGTH)}`;

  return `${formatWhen(exam)}${rooms}`;
};

const formatExam = (exam: Exam): string =>
  `- ${formatSubject(exam)}: ${formatSlot(exam)}`;

const formatMove = ({
  current,
  previous,
}: {
  current: Exam;
  previous: Exam;
}): string => {
  const previousWhen = formatWhen(previous);
  const currentWhen = formatWhen(current);
  const addedRooms = current.rooms.filter(
    (room) => !previous.rooms.includes(room),
  );
  const removedRooms = previous.rooms.filter(
    (room) => !current.rooms.includes(room),
  );
  const details = [
    previousWhen === currentWhen
      ? currentWhen
      : `~~${previousWhen}~~ → ${currentWhen}`,
    ...(addedRooms.length === 0
      ? []
      : [
          `додадени простории: ${formatText(addedRooms.join(', '), MAX_ROOMS_LENGTH)}`,
        ]),
    ...(removedRooms.length === 0
      ? []
      : [
          `отстранети простории: ${formatText(removedRooms.join(', '), MAX_ROOMS_LENGTH)}`,
        ]),
  ];

  return details.join('; ');
};

const formatChange = ({ added, isUnplaced, removed }: ExamChange): string => {
  const [current] = added;
  const [previous] = removed;
  let details: string;

  // Pair only when it is clear which slot became which.
  if (
    current !== undefined &&
    previous !== undefined &&
    added.length === 1 &&
    removed.length === 1
  ) {
    details = formatMove({ current, previous });
  } else if (isUnplaced) {
    details = `~~${removed.map(formatSlot).join('; ')}~~ → надвор од табелата, без доделена просторија`;
  } else {
    details = [
      ...removed.map((exam) => `отстранет термин: ${formatSlot(exam)}`),
      ...added.map((exam) => `додаден термин: ${formatSlot(exam)}`),
    ].join('; ');
  }

  return `- ${bold(formatText((current ?? previous)?.subject ?? '', MAX_SUBJECT_LENGTH))}: ${details}`;
};

const formatDiff = ({ added, changed, removed }: ExamDiff): string => {
  const sections = [
    ['Изменети испити', changed.map(formatChange)],
    ['Додадени испити', added.map(formatExam)],
    ['Отстранети испити', removed.map(formatExam)],
  ] as const;
  const lines: string[] = [];
  let length = 0;
  let hiddenCount = 0;

  for (const [label, entries] of sections) {
    let isLabelled = false;

    for (const entry of entries) {
      const next = isLabelled ? [entry] : [bold(label), entry];
      const nextLength = next.join('\n').length + 1;

      if (hiddenCount > 0 || length + nextLength > MAX_CHANGES_LENGTH) {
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

export const createExamUpdateComponent = (
  title: string,
  link: string,
  diff: ExamDiff | undefined,
): ContainerBuilder =>
  new ContainerBuilder().addTextDisplayComponents(
    (text) =>
      text.setContent(
        heading(
          hyperlink(
            truncateString(escapeDiscordText(title), MAX_TITLE_LENGTH),
            link,
          ),
          HeadingLevel.Two,
        ),
      ),
    (text) =>
      text.setContent(
        diff === undefined ? 'Распоредот е ажуриран.' : formatDiff(diff),
      ),
  );
