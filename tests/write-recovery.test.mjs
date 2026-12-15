import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AlbumStore } from '../backend/album-studio.mjs';
import { ProjectStore } from '../backend/project-store.mjs';
import { SourceStore } from '../backend/source-store.mjs';
import { createProject } from '../src/store.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-write-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('failed source publication cannot advance the recovery snapshot', async t => {
  const root = await fixture(t);
  const store = new SourceStore(root);
  const original = await store.create({ title: 'Committed take' });
  const primary = store.sourceFile(original.id);
  await rename(primary, primary + '.saved');
  await mkdir(primary);
  const take = await store.allocateTake(original.id, '.wav');
  await assert.rejects(store.addTake(original.id, { id: take.takeId, file: take.relativeFile, name: 'Staged' }));
  await rm(primary, { recursive: true });
  const recovered = await new SourceStore(root).read(original.id);
  assert.equal(recovered.revision, original.revision);
  assert.equal(recovered.recovered, true);
  assert.deepEqual(recovered.takes, []);
});

test('source removal preserves WAV bytes when the recovery snapshot cannot commit', async t => {
  const root = await fixture(t);
  const store = new SourceStore(root);
  const source = await store.create({ title: 'Source bytes' });
  const take = await store.allocateTake(source.id, '.wav');
  const bytes = Buffer.from('test audio bytes');
  await mkdir(path.dirname(take.path));
  await writeFile(take.path, bytes);
  const added = await store.addTake(source.id, { id: take.takeId, file: take.relativeFile, name: 'Take' });
  const backup = store.backupFile(source.id);
  await rename(backup, backup + '.saved');
  await mkdir(backup);
  const removed = await store.deleteTake(source.id, take.takeId, added.revision);
  assert.equal(removed.backupPending, true);
  assert.deepEqual(await readFile(take.path), bytes);
  const reopened = new SourceStore(root);
  assert.deepEqual((await reopened.read(source.id)).takes, []);
  await rm(backup, { recursive: true });
  await reopened.ensureRecoverySnapshot(source.id);
  await writeFile(store.sourceFile(source.id), '{broken');
  assert.deepEqual((await reopened.read(source.id)).takes, []);
  assert.deepEqual(await readFile(take.path), bytes);
});

test('failed project publication keeps the last committed recovery revision', async t => {
  const root = await fixture(t);
  const store = new ProjectStore(root, root);
  const original = await store.save(createProject({ title: 'Committed project' }), null, 'manual');
  const current = path.join(store.folder(original.project.id), 'current.json');
  await rename(current, current + '.saved');
  await mkdir(current);
  await assert.rejects(store.save({ ...original.project, title: 'Uncommitted' }, original.revision, 'manual'));
  await rm(current, { recursive: true });
  const reopened = new ProjectStore(root, root);
  const recovered = await reopened.read(original.project.id);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.revision, original.revision);
  assert.equal(recovered.project.title, original.project.title);
  assert.equal((await reopened.backups(original.project.id)).length, 1);
});

test('album snapshot allows explicit recovery and preserves the damaged record', async t => {
  const root = await fixture(t);
  const store = new AlbumStore(root, new SourceStore(root));
  const album = await store.create({ title: 'Initial album' });
  const committed = await store.update(album.id, { revision: album.revision, title: 'Committed album', artist: '', tracks: [] });
  await writeFile(store.file(album.id), '{broken');
  const reopened = new AlbumStore(root, new SourceStore(root));
  const recovered = await reopened.read(album.id);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.title, committed.title);
  await assert.rejects(reopened.update(album.id, { revision: recovered.revision, title: 'Edit', artist: '', tracks: [] }), { status: 409 });
  const restored = await reopened.restore(album.id, recovered.revision);
  assert.ok(restored.revision > recovered.revision + 1);
  assert.equal((await reopened.read(album.id)).recovered, undefined);
  const damaged = (await readdir(store.folder(album.id))).find(name => name.startsWith('album.damaged-'));
  assert.equal(await readFile(path.join(store.folder(album.id), damaged), 'utf8'), '{broken');
});
