import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, rm, stat, mkdir, open, rename } from 'node:fs/promises';
import path from 'node:path';
import { guardWorkspacePath } from './mcp-service.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bytesDigest = value => createHash('sha256').update(value).digest('hex');
const journalId = /^[a-f0-9-]{36}\.json$/;

export async function atomicJson(filename, value) {
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, 'wx');
    await handle.writeFile(JSON.stringify(value, null, 2));
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporary, filename);
  } finally {
    await handle?.close();
    await rm(temporary, { force: true }).catch(() => {});
  }
}

// The primary JSON rename is the only commit point. Recovery never repeats the mutation.
export function createTransactionJournal(root, { write = atomicJson, remove = rm } = {}) {
  const pendingDir = path.join(root, 'transactions', 'pending');
  const receiptsDir = path.join(root, 'transactions', 'receipts');
  const retiredDir = path.join(root, 'transactions', 'retired');
  const pending = new Map();
  const pendingRetirements = new Map();
  const target = async relative => {
    if (typeof relative !== 'string' || path.isAbsolute(relative)) throw new Error('Invalid transaction path.');
    const filename = path.resolve(root, relative);
    if (filename === root) throw new Error('Invalid transaction path.');
    await guardWorkspacePath(root, filename);
    return filename;
  };
  const read = async filename => {
    try { return JSON.parse(await readFile(filename, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  };
  const fingerprintOf = async filename => {
    try { return bytesDigest(await readFile(filename)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  async function verifyAssets(record) {
    for (const asset of record.assets) {
      const filename = await target(asset);
      if (!(await stat(filename)).isFile()) throw new Error('A transaction asset is unavailable.');
      const expected = record.assetHashes?.[asset];
      if (expected) {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(filename)) hash.update(chunk);
        if (hash.digest('hex') !== expected) throw new Error('Transaction asset checksum mismatch.');
      }
    }
  }
  async function readReceipt(filename) {
    const value = await read(filename);
    if (!value) return null;
    const { checksum, ...record } = value;
    if (checksum !== digest(record) || `${record.id}.json` !== path.basename(filename)) {
      throw new Error('Transaction receipt checksum failed.');
    }
    return record;
  }
  async function settle(record) {
    const primary = await target(record.primary);
    const fingerprint = await fingerprintOf(primary);
    const committed = fingerprint === record.after;
    if (!committed && fingerprint !== record.before) {
      throw Object.assign(new Error('Transaction revision or checksum mismatch. No data was removed.'), { status: 409 });
    }
    if (committed) {
      await verifyAssets(record);
      if (record.backup) await write(await target(record.backup), record.snapshot, 'backup');
    } else {
      for (const asset of record.rollback) await remove(await target(asset), { force: true });
    }
    const receipt = await target(path.relative(root, path.join(receiptsDir, `${record.id}.json`)));
    const outcome = committed ? 'committed' : 'rolled_back';
    const previous = await readReceipt(receipt);
    if (previous && previous.outcome !== outcome) throw new Error('Transaction outcome disagrees with its receipt.');
    if (!previous) {
      const entry = { schema: 1, id: record.id, outcome, primary: record.primary, before: record.before,
        after: record.after, assets: record.assets, assetHashes: record.assetHashes, event: record.event, recordedAt: new Date().toISOString() };
      await write(receipt, { ...entry, checksum: digest(entry) }, 'audit');
    }
    if (committed) {
      for (const asset of record.retire ?? []) await remove(await target(asset), { force: true });
    }
    await remove(await target(path.relative(root, path.join(pendingDir, `${record.id}.json`))), { force: true });
    return outcome;
  }
  async function settleRetirement(marker, record) {
    const retired = await target(path.relative(root, path.join(retiredDir, record.id)));
    const active = await target(record.active);
    const receipt = await target(path.relative(root, path.join(receiptsDir, `${record.id}.json`)));
    const previous = await readReceipt(receipt);
    const archived = await stat(retired).then(info => info.isDirectory(), error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    if (!previous && !archived && !(await stat(active).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }))?.isDirectory()) throw new Error('Cannot determine the outcome of record retirement.');
    if (!previous) {
      const entry = { schema: 1, id: record.id, outcome: archived ? 'committed' : 'rolled_back',
        primary: record.active, event: { operation: 'record-delete', actor: 'local-ui', kind: record.kind },
        recordedAt: new Date().toISOString() };
      await write(receipt, { ...entry, checksum: digest(entry) }, 'audit');
    }
    if (archived) await remove(retired, { recursive: true, force: true });
    await remove(marker, { force: true });
  }

  return {
    isPending(filename) { return pending.has(path.relative(root, filename)); },
    async committedRequest(requestId, operation) {
      await guardWorkspacePath(root, receiptsDir);
      const entries = await readdir(receiptsDir).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      for (const name of entries.filter(name => journalId.test(name))) {
        const receipt = await readReceipt(await target(path.relative(root, path.join(receiptsDir, name))));
        if (receipt?.outcome === 'committed' && receipt.event?.requestId === requestId &&
          receipt.event.operation === operation) return receipt.event;
      }
      return null;
    },
    async recover() {
      await guardWorkspacePath(root, pendingDir);
      const names = await readdir(pendingDir).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      for (const name of names.filter(name => journalId.test(name))) {
        const filename = await target(path.relative(root, path.join(pendingDir, name)));
        const envelope = await read(filename);
        if (!envelope || envelope.digest !== digest(envelope.record) || `${envelope.record?.id}.json` !== name) {
          throw new Error('Transaction journal checksum failed.');
        }
        await settle(envelope.record);
      }
      await guardWorkspacePath(root, retiredDir);
      const retired = await readdir(retiredDir, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const entry of retired) {
        if (!entry.isFile() || !/^(source|project)-[a-f0-9-]{36}\.json$/.test(entry.name)) continue;
        const marker = await target(path.relative(root, path.join(retiredDir, entry.name)));
        const envelope = await read(marker);
        if (!envelope || envelope.digest !== digest(envelope.record) || `${envelope.record?.id}.json` !== entry.name) {
          throw new Error('Record retirement journal checksum failed.');
        }
        await settleRetirement(marker, envelope.record);
      }
    },
    async retireDirectory(directory, kind) {
      if (!['source', 'project'].includes(kind)) throw new Error('Invalid record retirement.');
      const active = await target(path.relative(root, directory));
      const pendingRetirement = pendingRetirements.get(active);
      if (pendingRetirement) {
        await settleRetirement(pendingRetirement.marker, pendingRetirement.record);
        pendingRetirements.delete(active);
      }
      const record = { id: `${kind}-${randomUUID()}`, active: path.relative(root, active), kind };
      const retired = await target(path.relative(root, path.join(retiredDir, record.id)));
      const marker = await target(path.relative(root, path.join(retiredDir, `${record.id}.json`)));
      await write(marker, { record, digest: digest(record) }, 'prepare');
      try { await rename(active, retired); }
      catch (error) {
        try { await settleRetirement(marker, record); }
        catch { pendingRetirements.set(active, { marker, record }); }
        throw error;
      }
      try { await settleRetirement(marker, record); }
      catch (error) { console.error('Retired record awaits cleanup:', record.id, error.code); return false; }
      return true;
    },
    async publish({ primary, value, backup, snapshot, assets = [], assetHashes = {}, rollback = [], retire = [], event = {}, stage, expectedRevision }) {
      const relative = path.relative(root, primary);
      await target(relative);
      if (pending.has(relative)) {
        const previous = pending.get(relative);
        if (!previous) throw Object.assign(new Error('A transaction is already writing this record.'), { status: 409 });
        pending.set(relative, null);
        try { await settle(previous); }
        catch (error) { pending.set(relative, previous); throw error; }
      }
      pending.set(relative, null);
      let record;
      let prepared = false;
      let committed = false;
      try {
        const before = await fingerprintOf(primary);
        if (expectedRevision !== undefined && (await read(primary))?.revision !== expectedRevision) {
          throw Object.assign(new Error('Transaction input revision differs from the current record.'), { status: 409 });
        }
        record = { id: randomUUID(), primary: relative, before, after: bytesDigest(JSON.stringify(value, null, 2)),
          backup: backup ? path.relative(root, backup) : null, snapshot: backup ? snapshot : undefined,
          assets: assets.map(file => path.relative(root, file)), rollback: rollback.map(file => path.relative(root, file)),
          retire: retire.map(file => path.relative(root, file)),
          assetHashes: Object.fromEntries(Object.entries(assetHashes).map(([file, hash]) => [path.relative(root, file), hash])), event };
        if (stage) {
          for (const asset of record.assets.filter(asset => record.rollback.includes(asset))) {
            const existing = await stat(await target(asset)).catch(error => {
              if (error.code === 'ENOENT') return null;
              throw error;
            });
            if (existing) throw Object.assign(new Error('Transaction asset destination already exists.'), { status: 409, preserveAssets: true });
          }
        }
        const filename = await target(path.relative(root, path.join(pendingDir, `${record.id}.json`)));
        await write(filename, { record, digest: digest(record) }, 'prepare');
        prepared = true;
        await stage?.();
        await verifyAssets(record);
        if (await fingerprintOf(primary) !== before) throw Object.assign(new Error('Transaction revision changed before publication.'), { status: 409 });
        await write(primary, value, 'primary');
        committed = true;
        await settle(record);
        pending.delete(relative);
        return { transactionId: record.id, pending: false };
      } catch (error) {
        if (!prepared) { pending.delete(relative); throw error; }
        try {
          const outcome = await settle(record);
          pending.delete(relative);
          if (outcome === 'committed') return { transactionId: record.id, pending: false };
        } catch (recoveryError) {
          pending.set(relative, record);
          console.error('Transaction recovery pending:', record.id, recoveryError.code || recoveryError.message);
          if (committed) return { transactionId: record.id, pending: true };
          throw Object.assign(new Error('Transaction outcome needs recovery.'), { status: 503, preserveAssets: true, cause: error });
        }
        throw error;
      }
    }
  };
}
