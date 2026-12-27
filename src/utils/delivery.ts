import {
  type APIMessageTopLevelComponent,
  ComponentType,
  type JSONEncodable,
} from 'discord.js';

export const MAX_COMPONENTS_PER_MESSAGE = 40;
export const MAX_POSTS_PER_MESSAGE = 4;
export const MAX_TEXT_LENGTH_PER_MESSAGE = 4_000;

const HEADING_REGEX = /^#{1,3} /u;
const SHORTENED_NOTE =
  '-# Дел од објавата е изоставен бидејќи е предолга за Discord.';

export type MaterializedBatch = {
  components: APIMessageTopLevelComponent[];
  postCount: number;
};

export type MaterializedDelivery = {
  batches: MaterializedBatch[];
  shortenedPostCount: number;
  skippedPostCount: number;
};

const countComponentTree = (value: unknown): number => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return 0;
  }

  const component = value as {
    accessory?: unknown;
    components?: unknown;
  };
  let count = 1;

  if (Array.isArray(component.components)) {
    count += component.components.reduce<number>(
      (total, child) => total + countComponentTree(child),
      0,
    );
  }
  if (component.accessory !== undefined) {
    count += countComponentTree(component.accessory);
  }

  return count;
};

const countTextLength = (value: unknown): number => {
  if (value === null || typeof value !== 'object') {
    return 0;
  }

  const { components, content } = value as {
    components?: unknown;
    content?: unknown;
  };
  const ownLength = typeof content === 'string' ? content.length : 0;

  return Array.isArray(components)
    ? components.reduce<number>(
        (total, child) => total + countTextLength(child),
        ownLength,
      )
    : ownLength;
};

/**
 * Gives a post the configured color, unless it has one of its own.
 *
 * @param post - The post component builder.
 * @param accentColor - The color from the configuration.
 * @returns The post with its color.
 */
export const withAccentColor = (
  post: JSONEncodable<APIMessageTopLevelComponent>,
  accentColor: number | undefined,
): JSONEncodable<APIMessageTopLevelComponent> => ({
  toJSON: () => {
    const component = post.toJSON();

    if (
      accentColor === undefined ||
      component.type !== ComponentType.Container
    ) {
      return component;
    }

    return {
      ...component,
      // eslint-disable-next-line camelcase -- The name in Discord's API
      accent_color: component.accent_color ?? accentColor,
    };
  },
});

type PreparedPost = {
  component: APIMessageTopLevelComponent;
  count: number;
  isShortened: boolean;
  textLength: number;
};

const getTexts = (value: unknown): string[] => {
  if (value === null || typeof value !== 'object') {
    return [];
  }

  const { components, content } = value as {
    components?: unknown;
    content?: unknown;
  };

  return [
    ...(typeof content === 'string' && content !== '' ? [content] : []),
    ...(Array.isArray(components) ? components.flatMap(getTexts) : []),
  ];
};

// Drops the longest texts first. The title has the link, so it stays unless it
// is too long by itself.
const shortenPost = (
  post: APIMessageTopLevelComponent,
  fits: (candidate: APIMessageTopLevelComponent) => boolean,
): APIMessageTopLevelComponent | undefined => {
  if (post.type !== ComponentType.Container) return undefined;

  const createPost = (contents: string[]): APIMessageTopLevelComponent => ({
    ...post,
    components: [...contents, SHORTENED_NOTE].map((content) => ({
      content,
      type: ComponentType.TextDisplay as const,
    })),
  });
  const texts = getTexts(post);
  const title = texts.find((text) => HEADING_REGEX.test(text)) ?? texts[0];
  const isTitleKept = title !== undefined && fits(createPost([title]));

  while (texts.length > 0) {
    const shortened = createPost(texts);

    if (fits(shortened)) return shortened;

    const lengths = texts.map((text) =>
      isTitleKept && text === title ? 0 : text.length,
    );
    texts.splice(lengths.lastIndexOf(Math.max(...lengths)), 1);
  }

  return undefined;
};

const preparePost = (
  candidate: JSONEncodable<APIMessageTopLevelComponent>,
  mentionCount: number,
  mentionLength: number,
): PreparedPost | undefined => {
  const post = structuredClone(candidate.toJSON());
  const fits = (value: APIMessageTopLevelComponent): boolean =>
    countComponentTree(value) + mentionCount <= MAX_COMPONENTS_PER_MESSAGE &&
    countTextLength(value) + mentionLength <= MAX_TEXT_LENGTH_PER_MESSAGE;
  const component = fits(post) ? post : shortenPost(post, fits);

  return component === undefined
    ? undefined
    : {
        component,
        count: countComponentTree(component),
        isShortened: component !== post,
        textLength: countTextLength(component),
      };
};

/**
 * Materializes and packs post components into Discord messages. Posts that
 * exceed Discord's component or text limit are sent without their longest texts.
 * If nothing would be left, they are skipped and counted, so one oversized post
 * cannot block every other post. Serialization failures are not
 * skipped: they indicate a strategy bug and must fail preflight instead of silently
 * dropping a post.
 *
 * @param posts - Post component builders in feed order.
 * @param mention - Optional role mention added once per batch.
 * @returns The deliverable batches and how many posts were shortened or
 * skipped.
 */
export const materializeDeliveryBatches = (
  posts: Array<JSONEncodable<APIMessageTopLevelComponent>>,
  mention?: JSONEncodable<APIMessageTopLevelComponent>,
): MaterializedDelivery => {
  // Serialize each builder once and detach the payload from any shared builder
  // state, so retries reuse the same materialized JSON.
  const serializedMention = mention
    ? structuredClone(mention.toJSON())
    : undefined;
  const mentionCount = serializedMention
    ? countComponentTree(serializedMention)
    : 0;
  const mentionLength = countTextLength(serializedMention);
  const batches: MaterializedBatch[] = [];
  let current: APIMessageTopLevelComponent[] = [];
  let currentPosts = 0;
  let currentCount = mentionCount;
  let currentLength = mentionLength;
  let shortenedPostCount = 0;
  let skippedPostCount = 0;

  for (const candidate of posts) {
    const prepared = preparePost(candidate, mentionCount, mentionLength);

    if (prepared === undefined) {
      skippedPostCount += 1;
      continue;
    }

    const { component: post, count: postCount, textLength } = prepared;

    shortenedPostCount += Number(prepared.isShortened);

    if (
      currentPosts > 0 &&
      (currentPosts >= MAX_POSTS_PER_MESSAGE ||
        currentCount + postCount > MAX_COMPONENTS_PER_MESSAGE ||
        currentLength + textLength > MAX_TEXT_LENGTH_PER_MESSAGE)
    ) {
      batches.push({ components: current, postCount: currentPosts });
      current = [];
      currentPosts = 0;
      currentCount = mentionCount;
      currentLength = mentionLength;
    }

    if (serializedMention !== undefined && current.length === 0) {
      current.push(serializedMention);
    }
    current.push(post);
    currentPosts += 1;
    currentCount += postCount;
    currentLength += textLength;
  }

  if (current.length > 0) {
    batches.push({
      components: current,
      postCount: currentPosts,
    });
  }

  return { batches, shortenedPostCount, skippedPostCount };
};

/**
 * Splits a batch into one batch per post, repeating its role mention.
 *
 * @param batch - The batch to split.
 * @param batch.components - Its optional mention followed by its posts.
 * @param batch.postCount - How many of its components are posts.
 * @returns One batch per post, in the same order.
 */
export const splitBatch = (batch: MaterializedBatch): MaterializedBatch[] => {
  const { components, postCount } = batch;
  const mention = components.slice(0, components.length - postCount);

  return components
    .slice(components.length - postCount)
    .map((post) => ({ components: [...mention, post], postCount: 1 }));
};
