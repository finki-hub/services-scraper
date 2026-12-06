import { afterEach, describe, expect, it, vi } from 'vitest';

import { USER_AGENT } from '../src/utils/constants.js';
import { fetchWithTimeout } from '../src/utils/fetch.js';

const TEST_URL = 'https://example.invalid';

const createAbortableResponse = (
  signal: AbortSignal | null | undefined,
): Response => {
  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      signal?.addEventListener('abort', () => {
        streamController.error(signal.reason);
      });
    },
  });

  return new Response(body);
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchWithTimeout', () => {
  it('uses a 30-second timeout and preserves request options', async () => {
    const controller = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(controller.signal);
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok'));
    const headers = new Headers({ Authorization: 'token' });
    const init = { body: 'payload', headers, method: 'POST' };

    await fetchWithTimeout(TEST_URL, init);

    expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(TEST_URL);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      body: 'payload',
      method: 'POST',
      signal: controller.signal,
    });

    const sent = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);

    expect(sent.get('authorization')).toBe('token');
    expect(sent.get('user-agent')).toBe(USER_AGENT);
  });

  it('keeps a User-Agent the request sets, also on a Request', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok'));
    const agent = (call: number) =>
      new Headers(fetchMock.mock.calls[call]?.[1]?.headers).get('user-agent');

    await fetchWithTimeout(TEST_URL, { headers: { 'User-Agent': 'own' } });
    await fetchWithTimeout(
      new Request(TEST_URL, { headers: { 'User-Agent': 'request' } }),
    );

    expect(agent(0)).toBe('own');
    expect(agent(1)).toBe('request');
  });

  it('combines the timeout and caller cancellation signals', async () => {
    const timeoutController = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeoutController.signal);
    const callerController = new AbortController();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok'));

    await fetchWithTimeout(TEST_URL, {
      signal: callerController.signal,
    });

    const signal = fetchMock.mock.calls[0]?.[1]?.signal;

    expect(signal).toBeDefined();
    expect(signal).not.toBe(callerController.signal);
    expect(signal).not.toBe(timeoutController.signal);

    expect(signal?.reason).toBeUndefined();

    callerController.abort(new Error('caller stopped'));

    expect(signal?.reason).toStrictEqual(new Error('caller stopped'));
  });

  it('uses a Request signal when init does not supply one', async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(
      new AbortController().signal,
    );
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok'));
    const request = new Request(TEST_URL, {
      signal: controller.signal,
    });

    await fetchWithTimeout(request);

    const signal = fetchMock.mock.calls[0]?.[1]?.signal;

    expect(signal?.reason).toBeUndefined();

    controller.abort();

    expect(signal?.reason).toBeDefined();
  });

  it('keeps the timeout signal active while the response body is being read', async () => {
    const timeoutController = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeoutController.signal);
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) =>
      Promise.resolve(createAbortableResponse(init?.signal)),
    );

    const response = await fetchWithTimeout(TEST_URL);
    const responseBody = response.text();
    timeoutController.abort(new DOMException('Timed out', 'TimeoutError'));

    await expect(responseBody).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});
