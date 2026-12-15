import { guardWorkspacePath } from './mcp-service.mjs';
import { appendFile, mkdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

export async function audioChecksum(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

export function createAuditLog(dataRoot) {
  const directory = path.join(dataRoot, 'audit');
  const filename = path.join(directory, 'operations.jsonl');
  let pending = Promise.resolve();
  return event => {
    const record = { schemaVersion: 1, recordedAt: new Date().toISOString(), ...event };
    const operation = pending.catch(() => {}).then(async () => {
      await guardWorkspacePath(dataRoot, filename);
      await mkdir(directory, { recursive: true });
      await appendFile(filename, JSON.stringify(record) + '\n', { encoding: 'utf8', flush: true });
    });
    pending = operation;
    return operation;
  };
}
