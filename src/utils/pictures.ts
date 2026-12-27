import * as cheerio from 'cheerio';

import { isFacultyImage } from './images.js';

const MAX_PICTURES = 4;
// Smaller ones are icons.
const MIN_SIZE = 100;
// Large enough to read a poster, without the size of an original photo.
const MAX_WIDTH = 1_600;
const PICTURE_REGEX = /\.(?:gif|jpe?g|png|webp)$/iu;
const SIZE_REGEX = /-(?:\d+x\d+|scaled)(?=\.[a-z]+$)/iu;
// Added by the site when the same file is uploaded again.
const COPY_REGEX = /-1(?=\.[a-z]+$)/iu;

// The same picture is available in several sizes.
const getKey = (link: string): string => link.replace(SIZE_REGEX, '');

const getCopyKey = (link: string): string =>
  getKey(link).replace(COPY_REGEX, '');

const parsePicture = (link: string, base: string): string | undefined => {
  const url = URL.parse(link.trim(), base);

  return url !== null && isFacultyImage(url) && PICTURE_REGEX.test(url.pathname)
    ? url.href
    : undefined;
};

// The sizes are listed as addresses followed by their widths.
const findLargest = (sizes: string, base: string): string | undefined =>
  sizes
    .split(', ')
    .map((size) => {
      const [link = '', width = ''] = size.trim().split(' ', 2);

      return {
        link: parsePicture(link, base),
        width: Number.parseInt(width, 10),
      };
    })
    .filter(({ link, width }) => link !== undefined && width <= MAX_WIDTH)
    .toSorted((left, right) => right.width - left.width)
    .at(0)?.link;

// The size is not always known.
const isSmall = (size = ''): boolean => Number.parseInt(size, 10) < MIN_SIZE;

/**
 * Finds the pictures inside a post.
 *
 * @param html - The content of the post.
 * @param base - The address of the post.
 * @returns The addresses of the first few pictures.
 */
export const findPictures = (html: string, base: string): string[] => {
  const $ = cheerio.load(html);
  const pictures = new Map<string, string>();

  $('img[src]').each((_, element) => {
    const $image = $(element);
    const link = parsePicture($image.attr('src') ?? '', base);

    if (
      link === undefined ||
      pictures.has(getKey(link)) ||
      isSmall($image.attr('width')) ||
      isSmall($image.attr('height'))
    ) {
      return;
    }

    pictures.set(
      getKey(link),
      findLargest($image.attr('srcset') ?? '', base) ?? link,
    );
  });

  return pictures.values().take(MAX_PICTURES).toArray();
};

export const includesPicture = (pictures: string[], link: string): boolean =>
  pictures.some((picture) => getCopyKey(picture) === getCopyKey(link));
