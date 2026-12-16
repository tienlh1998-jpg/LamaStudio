import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicJson, createTransactionJournal } from '../backend/transaction-journal.mjs';
import { audioChecksum } from '../backend/audit-log.mjs';
import { AlbumStore } from '../backend/album-studio.mjs';
import { SourceStore } from '../backend/source-store.mjs';

async function workspace(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-transaction-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const primary = path.join(root, 'primary.json'), backup = path.join(root, 'backup.json');
  const asset = path.join(root, 'owned.wav'), source = path.join(root, 'source.wav');
  await writeFile(source, 'immutable QA source');
  const originalHash = await audioChecksum(source);
  const before = { revision: 1 }, after = { revision: 2, asset: 'owned.wav', approved: false };
  await atomicJson(primary, before);
  await atomicJson(backup, before);
  const config = { primary, value: after, backup, snapshot: after, assets: [asset], rollback: [asset],
    event: { operation: 'fixture-publication' }, stage: () => writeFile(asset, 'owned QA bytes', { flag: 'wx' }) };
  const values = async () => {
    assert.equal(await audioChecksum(source), originalHash);
    const directory = path.join(root, 'transactions', 'receipts');
    const names = await readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    return Promise.all(names.map(name => readFile(path.join(directory, name), 'utf8').then(JSON.parse)));
  };
  return { root, primary, backup, asset, config, before, after, values };
}
const load = file => readFile(file, 'utf8').then(JSON.parse);
const injected = code => Object.assign(new Error(`Injected ${code}`), { code });

for (const [boundary, code] of [['prepare', 'ENOSPC'], ['primary', 'EACCES'], ['backup', 'ENOSPC'], ['audit', 'EACCES']]) {
  test(`transaction adapter injects ${code} at ${boundary}`, async t => {
    const { root, primary, backup, asset, config, before, after, values } = await workspace(t);
    const journal = createTransactionJournal(root, {
      write: (file, value, step) => step === boundary ? Promise.reject(injected(code)) : atomicJson(file, value)
    });
    const committed = ['backup', 'audit'].includes(boundary);
    if (committed) assert.equal((await journal.publish(config)).pending, true);
    else await assert.rejects(journal.publish(config), { code });
    const restarted = createTransactionJournal(root);
    await restarted.recover();
    await restarted.recover();
    assert.deepEqual(await load(primary), committed ? after : before);
    assert.deepEqual(await load(backup), committed ? after : before);
    if (committed) assert.equal(await readFile(asset, 'utf8'), 'owned QA bytes');
    else await assert.rejects(readFile(asset), { code: 'ENOENT' });
    assert.deepEqual((await values()).map(value => value.outcome), boundary === 'prepare' ? [] : [committed ? 'committed' : 'rolled_back']);
  });
}

test('asset write failure removes only owned partial data', async t => {
  const { root, primary, asset, config, before, values } = await workspace(t);
  await assert.rejects(createTransactionJournal(root).publish({ ...config, stage: async () => {
    await writeFile(asset, 'partial bytes');
    throw injected('ENOSPC');
  } }), { code: 'ENOSPC' });
  assert.deepEqual(await load(primary), before);
  await assert.rejects(readFile(asset), { code: 'ENOENT' });
  assert.equal((await values())[0].outcome, 'rolled_back');
});

test('same-size staged corruption cannot publish invalid metadata', async t => {
  const { root, primary, asset, config, before, values } = await workspace(t);
  await assert.rejects(createTransactionJournal(root).publish({ ...config,
    assetHashes: { [asset]: '0'.repeat(64) } }), /asset checksum mismatch/);
  assert.deepEqual(await load(primary), before);
  await assert.rejects(readFile(asset), { code: 'ENOENT' });
  assert.equal((await values())[0].outcome, 'rolled_back');
});

for (const phase of ['before-primary', 'after-primary']) {
  test(`process termination ${phase} and repeated recovery`, async t => {
    const fixture = await workspace(t);
    const { root, primary, asset, before, after, values } = fixture;
    const script = `
      import { createTransactionJournal, atomicJson } from './backend/transaction-journal.mjs';
      import { writeFile } from 'node:fs/promises';
      const { root, config, phase } = JSON.parse(process.env.LAMA_FAULT_CASE);
      const stop = () => { console.log('checkpoint'); return new Promise(() => setInterval(() => {}, 1000)); };
      const tx = createTransactionJournal(root, { write: async (file, data, step) => {
        if (phase === 'before-primary' && step === 'primary') await stop();
        await atomicJson(file, data);
        if (phase === 'after-primary' && step === 'primary') await stop();
      } });
      await tx.publish({ ...config, stage: () => writeFile(config.assets[0], 'owned QA bytes') });
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
      env: { ...process.env, LAMA_FAULT_CASE: JSON.stringify({ root, config: fixture.config, phase }) }
    });
    const exited = once(child, 'exit');
    try { assert.match(String(await Promise.race([once(child.stdout, 'data').then(([bytes]) => bytes), exited])), /checkpoint/); }
    finally { child.kill(); await exited; }
    const interruptedRecovery = createTransactionJournal(root, { remove: async (file, opts) => {
      if (file.includes(`${path.sep}pending${path.sep}`)) throw injected('EACCES');
      await rm(file, opts);
    } });
    await assert.rejects(interruptedRecovery.recover(), { code: 'EACCES' });
    const socket = createServer().listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const { port } = socket.address();
    await new Promise(resolve => socket.close(resolve));
    const server = spawn(process.execPath, ['server.mjs'], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, PORT: String(port), LUMA_DATA_DIR: root, LUMA_CONFIG_DIR: path.join(root, 'config') }
    });
    const serverExit = once(server, 'exit');
    try {
      let ready = false;
      for (let i = 0; i < 100; i++) {
        ready = await fetch(`http://127.0.0.1:${port}/api/health`).then(response => response.ok).catch(() => false);
        if (ready) break;
        await delay(30);
      }
      assert.ok(ready, 'The server must finish recovery before starting HTTP.');
      assert.deepEqual(await readdir(path.join(root, 'transactions', 'pending')), []);
    } finally { server.kill(); await serverExit; }
    const restarted = createTransactionJournal(root);
    await restarted.recover();
    await restarted.recover();
    const committed = phase === 'after-primary';
    assert.deepEqual(await load(primary), committed ? after : before);
    if (committed) assert.equal(await readFile(asset, 'utf8'), 'owned QA bytes');
    else await assert.rejects(readFile(asset), { code: 'ENOENT' });
    assert.deepEqual((await values()).map(value => value.outcome), [committed ? 'committed' : 'rolled_back']);
  });
}

test('revision mismatch quarantines pending work and preserves evidence', async t => {
  const { root, primary, asset, config, values } = await workspace(t);
  const faulted = createTransactionJournal(root, { write: (file, value, step) =>
    step === 'backup' ? Promise.reject(injected('EACCES')) : atomicJson(file, value) });
  assert.equal((await faulted.publish(config)).pending, true);
  await atomicJson(primary, { revision: 9, approved: true });
  await assert.rejects(createTransactionJournal(root).recover(), { status: 409 });
  assert.deepEqual(await load(primary), { revision: 9, approved: true });
  assert.equal(await readFile(asset, 'utf8'), 'owned QA bytes');
  assert.deepEqual(await values(), []);
});

test('album lock rolls back snapshot on metadata failure and source approval survives an audit fault', async t => {
  const { root } = await workspace(t);
  let failAt;
  const journal = createTransactionJournal(root, { write: (file, value, step) =>
    step === failAt ? Promise.reject(injected('ENOSPC')) : atomicJson(file, value) });
  const sources = new SourceStore(root, journal);
  const albums = new AlbumStore(root, sources, journal);
  const source = await sources.create({ title: 'QA transaction' });
  const take = await sources.allocateTake(source.id, '.wav');
  await mkdir(path.dirname(take.path));
  await writeFile(take.path, 'source bytes');
  const checksum = await audioChecksum(take.path);
  const imported = await sources.addTake(source.id, { id: take.takeId, file: take.relativeFile });
  const version = await sources.allocateVersion(source.id);
  await mkdir(path.dirname(version.path));
  await writeFile(version.path, 'version bytes');
  const added = await sources.addVersion(source.id, { id: version.versionId, takeId: take.takeId,
    file: version.relativeFile, steps: [{ type: 'gain', gain: 0 }] }, imported.revision);
  const album = await albums.create({ title: 'QA album' });
  failAt = 'audit';
  const approved = await sources.approve(source.id, version.versionId, true, added.revision);
  assert.equal(approved.backupPending, true);
  assert.throws(() => sources.assertSettled(source.id), { status: 503 });
  const restarted = createTransactionJournal(root);
  await restarted.recover();
  assert.equal((await new SourceStore(root, restarted).read(source.id)).approvedVersionId, version.versionId);
  const store = new AlbumStore(root, new SourceStore(root, restarted), journal);
  failAt = 'primary';
  const lock = { revision: album.revision, sourceId: source.id, sourceRevision: approved.revision, versionId: version.versionId };
  await assert.rejects(store.lock(album.id, lock), { code: 'ENOSPC' });
  assert.deepEqual(await readdir(path.join(store.folder(album.id), 'tracks')), []);
  assert.equal((await store.read(album.id)).revision, album.revision);
  assert.equal(await audioChecksum(take.path), checksum);
  failAt = undefined;
  const valid = await store.lock(album.id, lock);
  assert.equal(valid.tracks[0].versionId, version.versionId);
  assert.equal(await readFile(store.audio(album.id, valid.tracks[0].id), 'utf8'), 'version bytes');
  await assert.rejects(store.lock(album.id, lock), { status: 409 });
});

test('directory retirement hides the record atomically and resumes only its owned cleanup', async t => {
  const { root, source } = await workspace(t);
  const journal = createTransactionJournal(root, { remove: (file, options) =>
    options.recursive ? Promise.reject(injected('EACCES')) : rm(file, options) });
  const store = new SourceStore(root, journal);
  const created = await store.create({ title: 'Retire only this fixture' });
  assert.equal((await store.delete(created.id, created.revision)).cleanupPending, true);
  assert.equal(await store.read(created.id), null);
  const restarted = createTransactionJournal(root);
  await restarted.recover();
  await restarted.recover();
  assert.deepEqual(await readdir(path.join(root, 'transactions', 'retired')), []);
  assert.equal(await readFile(path.join(root, 'source.wav'), 'utf8'), 'immutable QA source');
});
