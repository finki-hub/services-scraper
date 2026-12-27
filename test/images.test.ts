import {
  type APIMessageTopLevelComponent,
  ContainerBuilder,
  TextDisplayBuilder,
} from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { attachImages } from '../src/utils/images.js';

const UPLOADS = 'https://finki.ukim.mk/wp-content/uploads';
const LINK = `${UPLOADS}/a.png`;

const createPost = (url: string): APIMessageTopLevelComponent =>
  new ContainerBuilder()
    .addSectionComponents((section) =>
      section
        .addTextDisplayComponents(new TextDisplayBuilder().setContent('Текст'))
        .setThumbnailAccessory((thumbnail) => thumbnail.setURL(url)),
    )
    .toJSON();

const createGallery = (count: number, name = ''): APIMessageTopLevelComponent =>
  new ContainerBuilder()
    .addMediaGalleryComponents((gallery) =>
      gallery.addItems(
        Array.from({ length: count }, (_, index) => ({
          media: { url: `${UPLOADS}/${name}-${index}.png` },
        })),
      ),
    )
    .toJSON();

const mockImage = (body: string, { status = 200, type = 'image/png' } = {}) =>
  vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      new Response(body, { headers: { 'content-type': type }, status }),
    );

// A response can be read only once.
const mockImages = (body: string) => {
  const fetchMock = vi.spyOn(globalThis, 'fetch');

  for (let index = 0; index < 10; index++) {
    fetchMock.mockResolvedValueOnce(
      new Response(body, { headers: { 'content-type': 'image/png' } }),
    );
  }
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('attachImages', () => {
  it('uploads each image once and leaves the original message as it is', async () => {
    const fetchMock = mockImage('image');
    const posts = [createPost(LINK), createPost(LINK)];
    const { components, files } = await attachImages(posts);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(files).toStrictEqual([
      { attachment: Buffer.from('image'), name: 'image-0.png' },
    ]);
    expect(JSON.stringify(components)).not.toContain(LINK);
    expect(
      JSON.stringify(components).split('attachment://image-0.png'),
    ).toHaveLength(3);
    expect(JSON.stringify(posts)).toContain(LINK);
  });

  it.each([
    ['is missing', 'x', { status: 404 }],
    ['is a page', '<html>', { type: 'text/html; charset=utf-8' }],
    ['is empty', '', {}],
    ['is too large', 'x'.repeat(2_000_001), {}],
  ])('keeps the link of an image that %s', async (_, body, options) => {
    mockImage(body, options);

    await expect(attachImages([createPost(LINK)])).resolves.toStrictEqual({
      components: [createPost(LINK)],
      files: [],
    });
  });

  it('stops the download of an image that is too large', async () => {
    let chunkCount = 0;
    const body = new ReadableStream({
      pull: (controller) => {
        chunkCount += 1;
        controller.enqueue(new Uint8Array(1_000_000));
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, { headers: { 'content-type': 'image/png' } }),
    );
    const { files } = await attachImages([createPost(LINK)]);

    expect(files).toStrictEqual([]);
    expect(chunkCount).toBeLessThan(6);
  });

  it('keeps the link when the site cannot be reached', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('failed'));

    await expect(attachImages([createPost(LINK)])).resolves.toMatchObject({
      files: [],
    });
  });

  it('uploads the pictures of a gallery', async () => {
    mockImage('image');
    const { components, files } = await attachImages([createGallery(1)]);

    expect(files).toHaveLength(1);
    expect(JSON.stringify(components)).toContain('attachment://image-0.png');
  });

  it('keeps the links of images over the limit of files', async () => {
    mockImages('image');
    const { components, files } = await attachImages(
      [1, 2, 3].map((post) => createGallery(4, `${post}`)),
    );

    expect(files).toHaveLength(10);
    expect(JSON.stringify(components).split(UPLOADS)).toHaveLength(3);
  });

  it('keeps the links of images over the total size', async () => {
    mockImages('x'.repeat(1_900_000));
    const { components, files } = await attachImages([createGallery(6)]);

    expect(files).toHaveLength(4);
    expect(JSON.stringify(components).split(UPLOADS)).toHaveLength(3);
  });

  it.each([
    'https://example.test/a.png',
    'https://finki.ukim.mk.example.test/a.png',
  ])('does not download %s', async (link) => {
    const fetchMock = mockImage('image');
    const { files } = await attachImages([createPost(link)]);

    expect(files).toStrictEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
