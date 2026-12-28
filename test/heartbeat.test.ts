import { rm, utimes, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { beat, clearHeartbeat } from '../src/utils/heartbeat.js';

vi.mock('node:fs/promises', () => ({
  rm: vi.fn<() => Promise<void>>(async () => {}),
  utimes: vi.fn<() => Promise<void>>(async () => {}),
  writeFile: vi.fn<() => Promise<void>>(async () => {}),
}));

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
  vi.useRealTimers();
});

test('dates the heartbeat to the next run', async () => {
  await beat(3_600_000);

  expect(utimes).toHaveBeenCalledWith(expect.any(String), 3_600, 3_600);
});

test('a heartbeat that cannot be written does not stop the scraper', async () => {
  vi.mocked(writeFile).mockRejectedValueOnce(new Error('read-only'));

  await expect(beat(0)).resolves.toBeUndefined();
});

test('removes the heartbeat of the previous process', async () => {
  await clearHeartbeat();

  expect(rm).toHaveBeenCalledWith(expect.any(String), { force: true });
});
