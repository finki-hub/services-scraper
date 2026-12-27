import { describe, expect, it } from 'vitest';

import { findPictures, includesPicture } from '../src/utils/pictures.js';

const BASE = 'https://finki.ukim.mk/announcement/a/';
const UPLOADS = 'https://finki.ukim.mk/wp-content/uploads';

const find = (html: string): string[] => findPictures(html, BASE);

describe('findPictures', () => {
  it('finds the first few pictures once', () => {
    const images = ['a', 'a-300x200', 'b', 'c', 'd', 'e']
      .map((name) => `<img src="/wp-content/uploads/${name}.jpg">`)
      .join('');

    expect(find(images)).toStrictEqual(
      ['a', 'b', 'c', 'd'].map((name) => `${UPLOADS}/${name}.jpg`),
    );
  });

  it('prefers a larger size, but not the largest', () => {
    const sizes = [
      `${UPLOADS}/a-212x300.jpg 212w`,
      `${UPLOADS}/a-724x1024.jpg 724w`,
      `${UPLOADS}/a.jpg 4000w`,
    ].join(', ');

    expect(
      find(
        `<img src="${UPLOADS}/a-212x300.jpg" srcset="${sizes}" width="212" height="300">`,
      ),
    ).toStrictEqual([`${UPLOADS}/a-724x1024.jpg`]);
  });

  it.each([
    ['icons', `<img src="${UPLOADS}/a.png" width="16" height="16">`],
    ['other sites', '<img src="https://static.example.test/a.png">'],
    ['embedded data', '<img src="data:image/png;base64,AAAA">'],
    ['other files', `<img src="${UPLOADS}/a.svg">`],
  ])('ignores %s', (_, html) => {
    expect(find(html)).toStrictEqual([]);
  });
});

describe('includesPicture', () => {
  it.each([
    ['a.jpg', true],
    ['a-scaled.jpg', true],
    ['a-1.jpg', true],
    ['a-2.jpg', false],
    ['b.jpg', false],
  ])('compares %s with a smaller size', (name, expected) => {
    expect(
      includesPicture([`${UPLOADS}/a-225x300.jpg`], `${UPLOADS}/${name}`),
    ).toBe(expected);
  });
});
