import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { browserPath, runFFmpeg } from '../backend/render.mjs';
import { SourceStore } from '../backend/source-store.mjs';
import { ProjectStore } from '../backend/project-store.mjs';
import { createProject } from '../src/store.js';

const root = await mkdtemp(path.join(tmpdir(), 'lama-local-capabilities-'));
const config = path.join(root, 'config');
const listener = createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const { port } = listener.address();
await new Promise(resolve => listener.close(resolve));
const origin = `http://127.0.0.1:${port}`;
let server, exited, browser;
try {
  const store = new SourceStore(root);
  const source = await store.create({ title: 'Capability QA' });
  const take = await store.allocateTake(source.id, '.wav');
  await mkdir(path.dirname(take.path), { recursive: true });
  await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=2', take.path]);
  await store.addTake(source.id, { id: take.takeId, file: take.relativeFile, name: 'capability.wav', type: 'audio/wav' });
  const project = createProject({ title: 'Manual timing QA', lyrics: 'Fixture lyric', mode: 'karaoke' });
  await new ProjectStore(root, config).save(project);
  server = spawn(process.execPath, ['server.mjs'], { windowsHide: true, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), LUMA_DATA_DIR: root, LUMA_CONFIG_DIR: config, LUMA_ENABLE_ONNX: '0' } });
  exited = once(server, 'exit');
  let health;
  for (let i = 0; i < 100; i++) {
    health = await fetch(origin + '/api/health').then(r => r.json()).catch(() => null);
    if (health?.ok) break;
    await delay(50);
  }
  assert.equal(health?.optionalOnnx, 'DISABLED');
  const align = await fetch(origin + '/api/align', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project })
  });
  assert.equal(align.status, 503);
  assert.match((await align.json()).error, /ONNX đang tắt/);
  const vocal = await fetch(`${origin}/api/sources/${source.id}/vocal-qc`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetType: 'take', targetId: take.takeId })
  });
  assert.equal(vocal.status, 503);
  browser = await chromium.launch({ executablePath: await browserPath(), headless: true });
  const page = await browser.newPage({ acceptDownloads: true });
  const modelPosts = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && /\/(align|audio-tools|vocal-qc)$/.test(new URL(request.url()).pathname)) modelPosts.push(request.url());
  });
  await page.goto(origin);
  await page.locator('.sidebar [data-page=tools]').click();
  for (const tool of ['vocals', 'beat', 'stems', 'align']) {
    await page.locator(`[data-tool-status=${tool}]`).filter({ hasText: 'ONNX đang tắt' }).waitFor();
    assert.equal(await page.locator(`[data-tool=${tool}]`).isDisabled(), true);
  }
  assert.equal(await page.locator('[data-tool=analyze]').isEnabled(), true);
  await page.locator('.sidebar [data-page=sources]').click();
  await page.locator(`[data-source-open="${source.id}"]`).click();
  await page.locator('[data-source-tab=check]').click();
  await page.getByText('ONNX đang tắt', { exact: false }).waitFor();
  assert.equal(await page.locator('[data-source-vocal-qc]').isDisabled(), true);
  assert.equal(await page.locator('[data-source-analyze]').first().isEnabled(), true);
  await page.locator('.sidebar [data-page=albums]').click();
  await page.getByRole('heading', { name: 'Album Studio' }).waitFor();
  const albumTitle = page.locator('[data-album-create] [name=title]');
  await albumTitle.fill('Capability album QA');
  await page.locator('[data-album-create] button').click();
  await page.locator('[data-album-edition]').selectOption('radio');
  assert.equal(await page.locator('[data-album-edition]').inputValue(), 'radio');
  await page.locator('.sidebar [data-page=home]').click();
  await page.locator('[data-action=machine-settings]').focus();
  await page.keyboard.press('Enter');
  await page.locator('#machine-backups').selectOption('10');
  await page.locator('#save-machine-settings').click();
  await page.locator('#machine-backups').waitFor({ state: 'detached' });
  const settings = await page.request.get(origin + '/api/settings').then(response => response.json());
  assert.equal(settings.backupLimit, 10);
  await page.locator(`[data-open="${project.id}"]`).click();
  await page.locator('.engine-note').filter({ hasText: 'ONNX đang tắt' }).waitFor();
  assert.equal(await page.locator('[data-action=align]').isDisabled(), true);
  assert.equal(await page.locator('[data-action=export]').isEnabled(), true);
  const srt = page.waitForEvent('download');
  await page.locator('[data-action=export-srt]').focus();
  await page.keyboard.press('Enter');
  assert.match(await readFile(await (await srt).path(), 'utf8'), /Fixture lyric/);
  await page.locator('.timeline [data-action=add-line]').click();
  assert.deepEqual(modelPosts, []);
  assert.deepEqual(errors, []);

  const optional = await browser.newPage();
  await optional.route('**/api/health', route => route.fulfill({ json: {
    ...health, optionalOnnx: 'NOT_VERIFIED', providers: ['auto', 'cpu'], model: false, separationModel: true
  } }));
  await optional.goto(origin);
  await optional.locator('.sidebar [data-page=tools]').click();
  await optional.locator('[data-tool-status=align]').filter({ hasText: 'thiếu model' }).waitFor();
  assert.equal(await optional.locator('[data-tool=align]').isDisabled(), true);
  await optional.locator('[data-tool-status=stems]').filter({ hasText: 'có model · chưa nghiệm thu' }).waitFor();
  assert.equal(await optional.locator('[data-tool=stems]').isEnabled(), true);
  console.log('PASS: Edge default capability gates, settings persistence and keyboard SRT download; no model POST; manual timing and Album Studio remain accessible.');
} finally {
  await browser?.close();
  server?.kill();
  await exited;
  await rm(root, { recursive: true, force: true });
}
