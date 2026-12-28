import { rm, utimes, writeFile } from 'node:fs/promises';

// The health check in the Dockerfile reads the age of this file.
// eslint-disable-next-line sonarjs/publicly-writable-directories -- the container has only this process
const HEARTBEAT_FILE = '/tmp/heartbeat';

// The file of the previous process survives a restart of the container.
export const clearHeartbeat = async (): Promise<void> => {
  await rm(HEARTBEAT_FILE, { force: true });
};

// Dates the file to the next run, so that rare runs do not look stuck.
export const beat = async (nextRunMs: number): Promise<void> => {
  const nextRun = (Date.now() + nextRunMs) / 1_000;

  try {
    await writeFile(HEARTBEAT_FILE, '');
    await utimes(HEARTBEAT_FILE, nextRun, nextRun);
  } catch {
    // Without a new heartbeat, the health check fails.
  }
};
