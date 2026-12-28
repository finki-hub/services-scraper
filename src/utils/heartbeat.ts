import { writeFile } from 'node:fs/promises';

// The health check in the Dockerfile reads the age of this file.
// eslint-disable-next-line sonarjs/publicly-writable-directories -- the container has only this process
const HEARTBEAT_FILE = '/tmp/heartbeat';

export const beat = async (): Promise<void> => {
  try {
    await writeFile(HEARTBEAT_FILE, '');
  } catch {
    // Without a new heartbeat, the health check fails.
  }
};
