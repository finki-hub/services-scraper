import { describe, expect, it } from 'vitest';

import { formatDeadline } from '../src/utils/deadlines.js';

const PUBLISHED = '2026-12-14';
const FRIDAY = '⏰ Рок: петок, 18.12.2026 (<t:1797634740:R>)';
const format = (...lines: string[]) => formatDeadline(lines, PUBLISHED);

describe('formatDeadline', () => {
  it.each([
    [
      'Пополнете ја формата, најдоцна до 21.12.2026 (понеделник) до 23:59 часот.',
      '⏰ Рок: понеделник, 21.12.2026, 23:59 (<t:1797893940:R>)',
    ],
    [
      'Рок за пријавување: 16.12.2026 година.',
      '⏰ Рок: среда, 16.12.2026 (<t:1797461940:R>)',
    ],
    [
      'Краен рок за пријавување: 5 Јануари 2027 година, во 9:00 часот (CET).',
      '⏰ Рок: вторник, 05.01.2027, 09:00 (<t:1799136000:R>)',
    ],
    [
      'Уписот ќе се врши од 15.12. до 18.12.2026 година, заклучно со 18.12.2026, од 09:00 до 12:00 ч.',
      FRIDAY,
    ],
    [
      'Уписот ќе се врши од 15.12.2026 до 18.12.2026 година од 09:00 до 12:00 ч.',
      FRIDAY,
    ],
    [
      'Уписот ќе се одвива од 15.12.2026 до 18.12.2026, 09:00 - 12:00 часот.',
      FRIDAY,
    ],
    ['Запишувањето ќе се врши од 15.12 – 18.12.2026 година.', FRIDAY],
    [
      'Заверката на зимскиот семестар е продолжена до петок, 18 декември 2026.',
      FRIDAY,
    ],
    ['Пријавувањето на испити ќе се одвива до 18.12.2026', FRIDAY],
    [
      'Рокот за пополнување на анкетата е заклучно до 18.12.2026 година.',
      FRIDAY,
    ],
    [
      'Рокот за аплицирање е од 1 декември 2026 година до 18 декември 2026 година.',
      FRIDAY,
    ],
    [
      'Рокот за аплицирање почнува од 01.12.2026 и трае до 18.12.2026 година.',
      FRIDAY,
    ],
    [
      'Application deadline: December 20, 2026',
      '⏰ Рок: недела, 20.12.2026 (<t:1797807540:R>)',
    ],
  ])('finds the deadline in "%s"', (line, expected) => {
    expect(format('Почитувани,', line)).toBe(expected);
  });

  it.each([
    'Рокот за пополнување на формата е до среда (18.12.2026) до 23:59.',
    'Краен рок за пријавување: 18.12.2026 година (среда).',
  ])('ignores a date with another weekday in "%s"', (line) => {
    expect(format(line)).toBeUndefined();
  });

  it.each([
    ['no deadline', 'Предавањето е на 21.12.2026.'],
    ['a period for enrolment', 'Вториот уписен рок почнува на 21.12.2026.'],
    [
      'a last day for something else',
      'Студентите кои планираат да дипломираат најдоцна до 11.04.2027 не треба да запишуваат семестар.',
    ],
    [
      'a last day for objections',
      'Најдоцна до 16.12.2026 може да се достави приговор.',
    ],
    ['only a first day', 'Рокот за аплицирање почнува од 18.12.2026.'],
    [
      'a first day before another sentence',
      'Рокот за аплицирање почнува од 15.12.2026. Уплата до 18.12.2026.',
    ],
    [
      'a first day with a written month before another sentence',
      'Рокот за аплицирање почнува од 1 декември 2026. Уплата до 18.12.2026.',
    ],
    [
      'a first day before a last day for something else',
      'Рокот за аплицирање почнува од 15.12.2026, а уплатата е до 18.12.2026.',
    ],
    ['a deadline that has passed', 'Рок за пријавување: 13.12.2026.'],
    [
      'a period of something to apply for',
      'Студентите можат да се пријават за курсот од 15.12.2026 до 18.12.2026.',
    ],
    [
      'a period for objections',
      'Приговори се доставуваат од 15.12.2026 до 18.12.2026.',
    ],
    ['a day that does not exist', 'Рок за пријавување: 31.02.2027.'],
    ['an unknown month', 'Рок за пријавување: 5 некој 2027.'],
    ['a date without a year', 'Рок за пријавување: 21.12.'],
  ])('ignores %s', (_, line) => {
    expect(format(line)).toBeUndefined();
  });

  it('shows none when there are several', () => {
    expect(
      format(
        'Рок за пријавување: 16.12.2026.',
        'Документите се доставуваат најдоцна до 20.12.2026.',
      ),
    ).toBeUndefined();
  });

  it('shows the end of a period next to a last day for something else', () => {
    expect(
      format(
        'Уписот ќе се врши од 15.12.2026 до 18.12.2026.',
        'Студентите кои планираат да дипломираат најдоцна до 11.04.2027 не треба да запишуваат семестар.',
      ),
    ).toBe(FRIDAY);
  });

  it('shows none when periods end on different days', () => {
    expect(
      format(
        'Уписот ќе се врши од 15.12.2026 до 18.12.2026.',
        'Документите се доставуваат од 15.12.2026 до 20.12.2026.',
      ),
    ).toBeUndefined();
  });

  it('shows one that is repeated, without a time that differs', () => {
    expect(
      format(
        'Рок за пријавување: 16.12.2026 до 12:00.',
        'Да се достави најдоцна до 16.12.2026 до 14:00.',
      ),
    ).toBe('⏰ Рок: среда, 16.12.2026 (<t:1797461940:R>)');
  });

  it.each([
    [
      'the previous one when it was moved',
      'Рок за пријавување: 14.12.2026.',
      '⏰ Рок: ~~понеделник, 14.12.2026~~ → среда, 16.12.2026 (<t:1797461940:R>)',
    ],
    [
      'only the current one when it is the same',
      'Краен рок: 16.12.2026.',
      '⏰ Рок: среда, 16.12.2026 (<t:1797461940:R>)',
    ],
    [
      'only the current one when there was none',
      'Почитувани,',
      '⏰ Рок: среда, 16.12.2026 (<t:1797461940:R>)',
    ],
  ])('shows %s', (_, previous, expected) => {
    expect(
      formatDeadline(['Рок за пријавување: 16.12.2026.'], PUBLISHED, [
        previous,
      ]),
    ).toBe(expected);
  });
});
