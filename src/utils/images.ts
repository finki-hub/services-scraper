import type { APIMessageTopLevelComponent } from 'discord.js';

import { fetchWithTimeout } from './fetch.js';
import { logger } from './logger.js';
import { errorCategory } from './safe-error.js';

// A message has at most four posts, so its images stay within Discord's limit.
const MAX_IMAGE_SIZE = 2_000_000;
const HOST_REGEX = /(?:^|\.)finki\.ukim\.mk$/u;
const TYPE_REGEX = /^image\/(?<extension>gif|jpeg|png|webp)\b/iu;

export type ImageFile = { attachment: Buffer; name: string };

type MessageContent = {
  components: APIMessageTopLevelComponent[];
  files: ImageFile[];
};

type Thumbnail = { media: { url: string } };

const findThumbnails = (value: unknown): Thumbnail[] => {
  if (value === null || typeof value !== 'object') return [];

  const { accessory, components } = value as {
    accessory?: Partial<Thumbnail>;
    components?: unknown;
  };
  const nested = Array.isArray(components)
    ? components.flatMap((component) => findThumbnails(component))
    : [];

  return accessory?.media === undefined
    ? nested
    : [{ media: accessory.media }, ...nested];
};

const fetchImage = async (
  link: string,
  index: number,
): Promise<ImageFile | undefined> => {
  const url = URL.parse(link);

  // Only the faculty's own images are downloaded.
  if (url?.protocol !== 'https:' || !HOST_REGEX.test(url.hostname)) {
    return undefined;
  }

  try {
    const response = await fetchWithTimeout(url, { redirect: 'error' });
    const type = response.headers.get('content-type') ?? '';
    const extension = TYPE_REGEX.exec(type)?.groups?.['extension'];
    const size = Number(response.headers.get('content-length') ?? 0);

    if (extension === undefined || size > MAX_IMAGE_SIZE || !response.ok) {
      await response.body?.cancel();

      return undefined;
    }

    const attachment = Buffer.from(await response.arrayBuffer());

    return attachment.length === 0 || attachment.length > MAX_IMAGE_SIZE
      ? undefined
      : { attachment, name: `image-${index}.${extension}` };
  } catch (error) {
    logger.warn(`Failed to fetch an image: ${errorCategory(error)}`);

    return undefined;
  }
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
  const thumbnails = copy.flatMap((component) => findThumbnails(component));
  const links = [...new Set(thumbnails.map(({ media }) => media.url))];
  const images = new Map(
    await Promise.all(
      links.map(
        async (link, index) => [link, await fetchImage(link, index)] as const,
      ),
    ),
  );

  for (const { media } of thumbnails) {
    const image = images.get(media.url);

    if (image !== undefined) media.url = `attachment://${image.name}`;
  }

  return {
    components: copy,
    files: images
      .values()
      .filter((image) => image !== undefined)
      .toArray(),
  };
};
