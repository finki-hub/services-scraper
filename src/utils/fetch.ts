import { USER_AGENT } from './constants.js';

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Fetch a resource with a bounded request-and-response-body lifetime, sending
 * the scraper's User-Agent unless the request sets one.
 *
 * @param input - The resource to fetch.
 * @param init - Optional fetch options, including caller cancellation.
 * @returns The response from the bounded fetch.
 */
export const fetchWithTimeout = (
  input: Request | string | URL,
  init?: RequestInit,
): Promise<Response> => {
  const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const callerSignal =
    init?.signal === undefined && input instanceof Request
      ? input.signal
      : (init?.signal ?? undefined);
  const signal =
    callerSignal === undefined
      ? timeoutSignal
      : AbortSignal.any([callerSignal, timeoutSignal]);

  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );

  if (!headers.has('user-agent')) {
    headers.set('user-agent', USER_AGENT);
  }

  return fetch(input, { ...init, headers, signal });
};

/**
 * Read a response body without holding more than the allowed size in memory.
 *
 * @param response - The response to read.
 * @param maxSize - The largest allowed size in bytes.
 * @returns All of its bytes, once the download is complete.
 */
export const readBody = async (
  response: Response,
  maxSize: number,
): Promise<Uint8Array> => {
  const chunks: Uint8Array[] = [];
  let size = 0;

  const body = response.body ?? [];

  for await (const chunk of body) {
    size += chunk.byteLength;

    // Leaving the loop also cancels the download.
    if (size > maxSize) {
      throw new Error('Response is too large');
    }

    chunks.push(chunk);
  }

  return new Uint8Array(Buffer.concat(chunks));
};

/**
 * Read the start of a text response, and cancel the rest of the download.
 *
 * @param response - The response to read.
 * @param maxSize - The size in bytes after which to stop.
 * @returns The text up to the end of the chunk that reaches the size.
 */
export const readStart = async (
  response: Response,
  maxSize: number,
): Promise<string> => {
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';

  const body = response.body ?? [];

  for await (const chunk of body) {
    size += chunk.byteLength;
    text += decoder.decode(chunk, { stream: true });

    if (size >= maxSize) return text;
  }

  return text + decoder.decode();
};
