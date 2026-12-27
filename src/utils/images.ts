import type { APIMessageTopLevelComponent } from 'discord.js';

import { fetchWithTimeout, readBody } from './fetch.js';
import { logger } from './logger.js';
import { errorCategory } from './safe-error.js';

const MAX_IMAGE_SIZE = 2_000_000;
// Discord's limits for a message are 10 files and 10 MB.
const MAX_FILES = 10;
const MAX_TOTAL_SIZE = 8_000_000;
const HOST_REGEX = /(?:^|\.)finki\.ukim\.mk$/u;
const TYPE_REGEX = /^image\/(?<extension>gif|jpeg|png|webp)\b/iu;

export type ImageFile = { attachment: Buffer; name: string };

type Image = { media: { url: string } };

type MessageContent = {
  components: APIMessageTopLevelComponent[];
  files: ImageFile[];
};

// Only the faculty's own images are downloaded.
export const isFacultyImage = ({ hostname, protocol }: URL): boolean =>
  protocol === 'https:' && HOST_REGEX.test(hostname);

// Images are thumbnails or items of a gallery.
const findImages = (value: unknown): Image[] => {
  if (value === null || typeof value !== 'object') return [];

  const {
    accessory,
    components,
    items = [],
  } = value as {
    accessory?: Partial<Image>;
    components?: unknown;
    items?: Image[];
  };
  const nested = [
    ...items,
    ...(Array.isArray(components)
      ? components.flatMap((component) => findImages(component))
      : []),
  ];

  return accessory?.media === undefined
    ? nested
    : [{ media: accessory.media }, ...nested];
};

const fetchImage = async (
  link: string,
  index: number,
): Promise<ImageFile | undefined> => {
  const url = URL.parse(link);

  if (url === null || !isFacultyImage(url)) return undefined;

  try {
    const response = await fetchWithTimeout(url, { redirect: 'error' });
    const type = response.headers.get('content-type') ?? '';
    const extension = TYPE_REGEX.exec(type)?.groups?.['extension'];

    if (extension === undefined || !response.ok) {
      await response.body?.cancel();

      return undefined;
    }

    const attachment = Buffer.from(await readBody(response, MAX_IMAGE_SIZE));

    return attachment.length === 0
      ? undefined
      : { attachment, name: `image-${index}.${extension}` };
  } catch (error) {
    logger.warn(`Failed to fetch an image: ${errorCategory(error)}`);

    return undefined;
  }
};

// Images that do not fit keep their links.
const limitSize = (
  images: ReadonlyArray<readonly [string, ImageFile | undefined]>,
): Map<string, ImageFile> => {
  const kept = new Map<string, ImageFile>();
  let size = 0;

  for (const [link, image] of images) {
    if (image === undefined) continue;

    const total = size + image.attachment.length;

    if (total > MAX_TOTAL_SIZE) continue;

    kept.set(link, image);
    size = total;
  }

  return kept;
};

/**
 * Copies the images of a message into it, because Discord stops showing them
 * once they are moved or deleted on the site. An image that cannot be copied
 * keeps its link.
 *
 * @param components - The components of the message, which are not changed.
 * @returns The components that use the copies, and the copies to upload.
 */
export const attachImages = async (
  components: APIMessageTopLevelComponent[],
): Promise<MessageContent> => {
  const copy = structuredClone(components);
  const shown = copy.flatMap((component) => findImages(component));
  const links = [...new Set(shown.map(({ media }) => media.url))];
  const images = limitSize(
    await Promise.all(
      links
        .slice(0, MAX_FILES)
        .map(
          async (link, index) => [link, await fetchImage(link, index)] as const,
        ),
    ),
  );

  for (const { media } of shown) {
    const image = images.get(media.url);

    if (image !== undefined) media.url = `attachment://${image.name}`;
  }

  return {
    components: copy,
    files: images.values().toArray(),
  };
};
