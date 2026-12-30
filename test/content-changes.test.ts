import { describe, expect, it } from 'vitest';

import {
  createContentChangeComponent,
  getContentChange,
} from '../src/utils/content-changes.js';

const LINK = 'https://finki.ukim.mk/announcement/item/';

const compare = (
  previous: string,
  current: string,
  titles: [previous: string, current: string] = ['Оглас', 'Оглас'],
) =>
  getContentChange(
    { html: previous, title: titles[0] },
    { html: current, title: titles[1] },
    { base: LINK, factsLabel: 'Изменет датум или место' },
  );

const getSections = (...parameters: Parameters<typeof compare>) =>
  Object.fromEntries(
    (compare(...parameters)?.sections ?? []).filter(
      ([, entries]) => entries.length > 0,
    ),
  );

const INSECURE_PROTOCOL = 'http:';
const HIDDEN_REGEX = /\+ уште \d+ промени/u;

const toPage = (word: string): string =>
  Array.from({ length: 60 }, (_, index) => {
    const text = `${word}${index} `.repeat(90);

    return `<p>${text}</p>`;
  }).join('');

describe('getContentChange', () => {
  it.each([
    ['spacing', '<p>Рок:  5 мај</p>', '<div>Рок:&nbsp;5\n мај</div>'],
    ['formatting', '<p>Рок: 5 мај</p>', '<p>Рок: <strong>5 мај</strong></p>'],
    ['line breaks', '<p>Прв ред<br>Втор ред</p>', '<p>Прв ред Втор ред</p>'],
    [
      'the protocol of a link',
      `<a href="${INSECURE_PROTOCOL}//finki.ukim.mk/a">Линк</a>`,
      '<a href="https://www.finki.ukim.mk/a">Линк</a>',
    ],
    ['a repeated title', '<h2>Оглас</h2><p>Текст</p>', '<p>Текст</p>'],
  ])('ignores %s', (_, previous, current) => {
    expect(compare(previous, current)).toBeUndefined();
  });

  it('shows the changed words with the words around them', () => {
    expect(
      getSections(
        '<p>Пријавите се достават најдоцна до 14.10.2026 година до Претседателот на Комисијата</p><p>Исто</p>',
        '<p>Пријавите се достават најдоцна до 16.10.2026 година до Претседателот на Комисијата</p><p>Исто</p>',
      ),
    ).toStrictEqual({
      'Изменет текст': [
        String.raw`- Пријавите се достават најдоцна до ~~14\.10.2026~~ **16\.10.2026** година до Претседателот на Комисијата`,
      ],
    });
  });

  it('lists added and removed text and links', () => {
    expect(
      getSections(
        '<p>Стар пасус со текст</p><a href="/old.pdf">Одлука</a>',
        '<p>Нешто сосема друго сега</p><a href="/new.pdf">Одлука</a>',
      ),
    ).toStrictEqual({
      'Додадени линкови': ['📄 [new.pdf](https://finki.ukim.mk/new.pdf)'],
      'Додаден текст': ['- Нешто сосема друго сега'],
      'Отстранети линкови': ['📄 [old.pdf](https://finki.ukim.mk/old.pdf)'],
      'Отстранет текст': ['- ~~Стар пасус со текст~~'],
    });
  });

  it('shows a link to another place in the same document', () => {
    expect(
      getSections(
        '<a href="/a.pdf#page=2">Одлука</a>',
        '<a href="/a.pdf#page=8">Одлука</a>',
      ),
    ).toStrictEqual({
      'Додадени линкови': ['📄 [a.pdf](https://finki.ukim.mk/a.pdf#page=8)'],
      'Отстранети линкови': ['📄 [a.pdf](https://finki.ukim.mk/a.pdf#page=2)'],
    });
  });

  it('shows a link with a long address and its first label', () => {
    const url = `https://finki.ukim.mk/${'a'.repeat(900)}`;

    expect(
      getSections(
        '',
        `<a href="${url}">Пријава</a><table><tr><td><a href="${url}">x</a></td></tr></table>`,
      )['Додадени линкови'],
    ).toStrictEqual([`🔗 [Пријава](${url})`]);
  });

  it('shows a changed title', () => {
    expect(
      getSections('', '', ['Упис до 5 мај', 'Упис до 9 мај']),
    ).toStrictEqual({
      'Изменет наслов': ['- Упис до ~~5~~ **9** мај'],
    });
  });

  it('lists nothing when only the order changed', () => {
    const change = compare('<p>Еден</p><p>Два</p>', '<p>Два</p><p>Еден</p>');

    expect(change).toBeDefined();
    expect(change?.sections.flatMap(([, entries]) => entries)).toStrictEqual(
      [],
    );
  });

  it('keeps Markdown from the site inside its own words', () => {
    const [entry] =
      getSections('<p>Цена 5 **денари~~</p>', '<p>Цена 6 **денари~~</p>')[
        'Изменет текст'
      ] ?? [];

    expect(entry).toBe(String.raw`- Цена ~~5~~ **6** \*\*денари\~\~`);
  });

  it('fits a large edit in one message', () => {
    const change = compare(toPage('стар'), toPage('нов'));

    if (change === undefined) throw new Error('missing change');

    const { components } = createContentChangeComponent(
      'Наслов '.repeat(100),
      LINK,
      { facts: [], sections: change.sections },
    ).toJSON();
    const text = components
      .map((component) => ('content' in component ? component.content : ''))
      .join('');

    expect(text.length).toBeLessThan(3_900);
    expect(text).toMatch(HIDDEN_REGEX);
  });
});
