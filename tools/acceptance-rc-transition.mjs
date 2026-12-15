import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { SourceStore } from '../backend/source-store.mjs';
import { AlbumStore } from '../backend/album-studio.mjs';
import { browserPath, runFFmpeg } from '../backend/render.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'lama-rc-browser-'));
const sources = new SourceStore(root);
const albums = new AlbumStore(root, sources);
let album = await albums.create({ title: 'QA · Pre-render transition' });
for (const [i, frequency] of [445, 554].entries()) {
  const source = await sources.create({ title: `Fixture ${i + 1}` });
  const take = await sources.allocateTake(source.id, '.wav');
  await mkdir(path.dirname(take.path), { recursive: true });
  await runFFmpeg(['-f', 'lavfi', '-i', `sine=f=${frequency}:r=48000:d=5`, take.path]);
  await sources.addTake(source.id, { id: take.takeId, file: take.relativeFile, name: 'fixture.wav', type: 'audio/wav' });
  const version = await sources.allocateVersion(source.id);
  await mkdir(path.dirname(version.path), { recursive: true });
  await runFFmpeg(['-i', take.path, '-c:a', 'pcm_s24le', version.path]);
  const added = await sources.addVersion(source.id, { id: version.versionId, file: version.relativeFile, takeId: take.takeId, steps: [{ type: 'gain', gain: 0 }] });
  const approved = await sources.approve(source.id, version.versionId, true, added.revision);
  album = await albums.lock(album.id, { revision: album.revision, sourceId: source.id, sourceRevision: approved.revision, versionId: version.versionId });
}
const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const { port } = socket.address();
socket.close();
await once(socket, 'close');
const origin = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['server.mjs'], { windowsHide: true, stdio: 'ignore',
  env: { ...process.env, PORT: String(port), LUMA_DATA_DIR: root, LUMA_CONFIG_DIR: path.join(root, 'config') } });
const exited = once(child, 'exit');
let browser;
try {
  for (let i = 0; i < 100; i++) {
    if (await fetch(origin).then(response => response.ok).catch(() => false)) break;
    assert.ok(i < 99);
    await delay(40);
  }
  browser = await chromium.launch({ executablePath: await browserPath(), headless: true });
  const page = await browser.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(origin);
  await page.locator('.sidebar [data-page=albums]').click();
  await page.locator('[data-transition-before]').click();
  await page.locator('dialog [data-gap]').fill('0.75');
  await page.locator('dialog [data-note]').fill('QA gap 0.75');
  await page.locator('dialog [data-play]').click();
  await page.getByText('Đang nghe thử. Thiết lập album chưa thay đổi.').waitFor();
  await page.locator('dialog [data-mono]').check();
  await page.locator('dialog [data-match]').check();
  await page.locator('dialog [data-stop]').click();
  await page.locator('dialog [data-gap]').fill('0.50');
  await page.locator('dialog [data-gap]').dispatchEvent('change');
  assert.equal(await page.locator('dialog [data-note]').inputValue(), '');
  await page.locator('dialog [data-gap]').fill('0.75');
  await page.locator('dialog [data-gap]').dispatchEvent('change');
  assert.equal(await page.locator('dialog [data-note]').inputValue(), 'QA gap 0.75');
  await page.locator('dialog [data-close]').click();
  assert.equal((await albums.read(album.id)).revision, album.revision);
  const download = await page.locator('a[download]').first().getAttribute('href');
  const downloaded = await page.request.get(origin + download);
  assert.deepEqual(await downloaded.body(), await readFile(albums.audio(album.id, album.tracks[0].id)));
  await page.getByText('Danh sách take nháp').click();
  await page.locator('[data-draft-source]').selectOption(album.tracks[0].sourceId);
  await page.locator('[data-draft-add]').click();
  await page.locator('[data-draft-remove]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('[data-album-render]').isDisabled(), true);
  assert.deepEqual((await albums.read(album.id)).tracks, JSON.parse(JSON.stringify(album.tracks)));
  const draftSummary = page.locator('details:not([open]) > summary').filter({ hasText: 'Danh sách take nháp' });
  if (await draftSummary.count()) await draftSummary.click();
  await page.locator('[data-draft-remove]').click();
  await page.waitForFunction(() => document.querySelector('[data-album-render]')?.disabled === false);
  assert.deepEqual((await albums.read(album.id)).draftTracks, []);
  assert.deepEqual(problems, []);
  console.log('PASS: Edge transition playback, mono/A-B, gap, scoped notes, byte-identical track download and isolated draft roster.');
} finally {
  await browser?.close();
  child.kill();
  await exited;
  await rm(root, { recursive: true, force: true });
}
