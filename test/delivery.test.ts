import { expect, test, vi } from 'vitest';

import { materializeDeliveryBatches } from '../src/utils/delivery.js';
import { createThesisContainer } from '../src/utils/thesis.js';

const componentCount = (value: unknown): number => {
  if (Array.isArray(value)) {
    return value.reduce<number>(
      (total, child) => total + componentCount(child),
      0,
    );
  }
  if (value === null || typeof value !== 'object') {
    return 0;
  }
  const item = value as { accessory?: unknown; components?: unknown };
  return (
    1 +
    (Array.isArray(item.components)
      ? item.components.reduce<number>(
          (total, child) => total + componentCount(child),
          0,
        )
      : 0) +
    (item.accessory === undefined ? 0 : componentCount(item.accessory))
  );
};

const builder = (value: unknown) => ({
  toJSON: vi.fn<() => unknown>(() => value),
});

test('packs actual recursive API component counts including mention and accessory', () => {
  const posts = Array.from({ length: 6 }, () =>
    builder({
      // A ContainerBuilder-style heavier EduPage card: header, separator,
      // and repeated label/value/separator groups.
      components: [
        { content: 'Title', type: 10 },
        { content: 'Classes', type: 10 },
        { type: 14 },
        ...Array.from({ length: 8 }, () => [
          { content: 'Field', type: 10 },
          { content: 'Before → after', type: 10 },
          { type: 14 },
        ]).flat(),
      ],
      type: 17,
    }),
  );
  const mention = builder({ type: 10 });

  const { batches } = materializeDeliveryBatches(
    posts as never,
    mention as never,
  );

  expect(batches).toHaveLength(6);

  for (const batch of batches) {
    expect(componentCount(batch.components)).toBe(29);
    expect(batch.postCount).toBe(1);
  }

  for (const post of posts) {
    expect(post.toJSON).toHaveBeenCalledOnce();
  }

  expect(mention.toJSON).toHaveBeenCalledOnce();
});

test('detaches materialized JSON from mutable builder output', () => {
  const source = {
    components: [{ content: 'before', type: 10 }],
    type: 17,
  };
  const post = builder(source);

  const { batches } = materializeDeliveryBatches([post] as never);
  const [batch] = batches;
  const sourceComponent = source.components[0];
  if (sourceComponent === undefined)
    throw new Error('missing source component');
  sourceComponent.content = 'after';

  const batchComponents = batch?.components[0] as
    undefined | { components: Array<{ content: string }> };

  expect(batchComponents?.components[0]?.content).toBe('before');
});

test('packs smaller component trees together without exceeding forty', () => {
  const posts = Array.from({ length: 9 }, () =>
    builder({
      components: Array.from({ length: 8 }, () => ({ type: 10 })),
      type: 17,
    }),
  );
  const { batches } = materializeDeliveryBatches(
    posts as never,
    builder({ type: 10 }) as never,
  );

  expect(batches.map((batch) => batch.postCount)).toStrictEqual([4, 4, 1]);

  for (const batch of batches) {
    expect(componentCount(batch.components)).toBeLessThanOrEqual(40);
  }
});

test('skips an individually oversized post without exposing any batch', () => {
  const posts = [
    builder({
      components: Array.from({ length: 40 }, () => ({ type: 10 })),
      type: 17,
    }),
  ];

  const { batches, skippedPostCount } = materializeDeliveryBatches(
    posts as never,
  );

  expect(skippedPostCount).toBe(1);
  expect(batches).toStrictEqual([]);
  expect(posts[0]?.toJSON).toHaveBeenCalledOnce();
});

test('skips an oversized post and delivers the remaining posts', () => {
  const oversized = builder({
    components: Array.from({ length: 40 }, () => ({ type: 10 })),
    type: 17,
  });
  const normal = builder({
    components: [{ type: 10 }],
    type: 17,
  });

  const { batches, skippedPostCount } = materializeDeliveryBatches([
    oversized,
    normal,
  ] as never);

  expect(skippedPostCount).toBe(1);
  expect(batches.map((batch) => batch.postCount)).toStrictEqual([1]);
  expect(componentCount(batches[0]?.components)).toBe(2);
});

test('rejects a post whose builder cannot be serialized', () => {
  const broken = {
    toJSON: () => {
      throw new Error('unserializable');
    },
  };
  const normal = builder({ components: [], type: 17 });

  expect(() => materializeDeliveryBatches([broken, normal] as never)).toThrow(
    'unserializable',
  );
});

test('packs and skips posts by total text length', () => {
  const textPost = (length: number) =>
    builder({
      components: [{ content: 'x'.repeat(length), type: 10 }],
      type: 17,
    });
  const { batches, skippedPostCount } = materializeDeliveryBatches(
    [textPost(1_990), textPost(2_000), textPost(11), textPost(3_991)] as never,
    builder({ content: 'm'.repeat(10), type: 10 }) as never,
  );

  expect(batches.map((batch) => batch.postCount)).toStrictEqual([2, 1]);
  expect(skippedPostCount).toBe(1);
});

test('shortens an oversized post but keeps its title, link, color and note', () => {
  const post = builder({
    // eslint-disable-next-line camelcase -- The name in Discord's API
    accent_color: 1,
    components: [
      {
        accessory: { media: { url: 'https://example.com/a.png' }, type: 11 },
        components: [
          { content: '## Title', type: 10 },
          { content: 'x'.repeat(3_990), type: 10 },
        ],
        type: 9,
      },
      { type: 14 },
      { content: '[Link](https://example.com)', type: 10 },
    ],
    type: 17,
  });

  const { batches, shortenedPostCount, skippedPostCount } =
    materializeDeliveryBatches([post] as never);

  expect(shortenedPostCount).toBe(1);
  expect(skippedPostCount).toBe(0);
  expect(batches).toStrictEqual([
    {
      components: [
        {
          // eslint-disable-next-line camelcase -- The name in Discord's API
          accent_color: 1,
          components: [
            { content: '## Title', type: 10 },
            { content: '[Link](https://example.com)', type: 10 },
            {
              content:
                '-# Дел од објавата е изоставен бидејќи е предолга за Discord.',
              type: 10,
            },
          ],
          type: 17,
        },
      ],
      postCount: 1,
    },
  ]);
});

test('leaves a post at the exact text limit unchanged', () => {
  const value = {
    components: [{ content: 'x'.repeat(4_000), type: 10 }],
    type: 17,
  };
  const { batches, shortenedPostCount } = materializeDeliveryBatches([
    builder(value),
  ] as never);

  expect(shortenedPostCount).toBe(0);
  expect(batches[0]?.components).toStrictEqual([value]);
});

test('shortens a post with too many components, leaving room for the mention', () => {
  const post = builder({
    components: Array.from({ length: 45 }, (_, index) => ({
      content: `Line ${index}`,
      type: 10,
    })),
    type: 17,
  });
  const { batches, shortenedPostCount } = materializeDeliveryBatches(
    [post] as never,
    builder({ content: '<@&1>', type: 10 }) as never,
  );

  expect(shortenedPostCount).toBe(1);
  expect(componentCount(batches[0]?.components)).toBe(40);
  expect(JSON.stringify(batches)).toContain('Line 0');
});

test('keeps the title of a shortened post even when it is the longest text', () => {
  const title = `## ${'t'.repeat(2_300)}`;
  const post = builder({
    components: [
      { content: title, type: 10 },
      { content: 'x'.repeat(1_900), type: 10 },
    ],
    type: 17,
  });
  const { batches } = materializeDeliveryBatches([post] as never);
  const content = JSON.stringify(batches);

  expect(content).toContain(title);
  expect(content).not.toContain('xxx');
});

test('keeps the linked title of a thesis, which is not its first text', () => {
  const thesis = createThesisContainer({
    content: 'Опис',
    identity: 'и'.repeat(1_500),
    people: [{ label: 'Ментор', name: 'м'.repeat(1_000) }],
    title: 'т'.repeat(2_000),
    typeLabel: 'Магистерски труд',
    url: 'https://example.com/thesis.pdf',
  });
  const { batches, shortenedPostCount } = materializeDeliveryBatches([thesis]);
  const content = JSON.stringify(batches);

  expect(shortenedPostCount).toBe(1);
  expect(content).toContain('ттт](https://example.com/thesis.pdf)');
  expect(content).not.toContain('иии');
});

test('drops a title that is too long by itself', () => {
  const post = builder({
    components: [
      { content: 't'.repeat(4_000), type: 10 },
      { content: 'Details', type: 10 },
    ],
    type: 17,
  });
  const { batches, shortenedPostCount } = materializeDeliveryBatches([
    post,
  ] as never);

  expect(shortenedPostCount).toBe(1);
  expect(JSON.stringify(batches)).toContain('Details');
  expect(JSON.stringify(batches)).not.toContain('ttt');
});

test('skips a post when none of its texts fit', () => {
  const post = builder({
    components: [{ content: 'x'.repeat(4_000), type: 10 }],
    type: 17,
  });
  const mention = builder({ content: '<@&1>', type: 10 });

  expect(
    materializeDeliveryBatches([post] as never, mention as never),
  ).toStrictEqual({
    batches: [],
    shortenedPostCount: 0,
    skippedPostCount: 1,
  });
});
