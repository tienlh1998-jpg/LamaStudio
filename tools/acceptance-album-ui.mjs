import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { browserPath, runFFmpeg, renderVideo } from '../backend/render.mjs';
import { cutShorts } from '../backend/shorts.mjs';
import ffmpeg from '../backend/ffmpeg-runtime.mjs';
import { createProject } from '../src/store.js';

const output = path.resolve(process.argv[2] ?? await mkdtemp(path.join(tmpdir(), 'lama-acceptance-')));
await mkdir(output, { recursive: true });
console.log('Evidence:', output);
const workspace = await mkdtemp(path.join(tmpdir(), 'lama-ui-data-'));
const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const { port } = listener.address();
listener.close();
await once(listener, 'close');
const origin = `http://127.0.0.1:${port}`;
const app = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port), LUMA_DATA_DIR: workspace, LUMA_CONFIG_DIR: path.join(workspace, 'machine') }, windowsHide: true, stdio: 'inherit' });
const appExit = once(app, 'exit');
let browser;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const long = process.argv.includes('--long');
const regularTrack = long ? 185 : 67;
const lastTrack = long ? 185 : 62;
const finalStart = 9 * regularTrack;
const totalSeconds = finalStart + lastTrack;
const previewStart = totalSeconds - 5;
const cueStart = lastTrack - 3;
const duration = file => {
  const log = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return Number(log.trim());
};
const testCue = (file, offset) => {
  const pcm = execFileSync(ffmpeg, ['-v', 'error', '-ss', String(offset), '-i', file, '-t', '0.4', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-']);
  assert.equal(pcm.length, 3200 * 4);
  let real = 0;
  let imag = 0;
  for (let i = 0; i < pcm.length / 4; i++) {
    const phase = 2 * Math.PI * 1777 * i / 8000;
    const value = pcm.readFloatLE(i * 4);
    real += value * Math.cos(phase);
    imag += value * Math.sin(phase);
  }
  return 2 * Math.hypot(real, imag) / (pcm.length / 4);
};
try {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await fetch(origin).then(response => response.ok).catch(() => false)) break;
    if (attempt === 79) throw new Error('LamaStudio did not start.');
    await sleep(50);
  }
  browser = await chromium.launch({ executablePath: await browserPath(), headless: true });
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(45000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  const sources = () => page.locator('.sidebar [data-page=sources]').click();
  const trackTitle = index => `Acceptance ${String(index + 1).padStart(2, '0')}`;
  const inputs = [];
  for (let index = 0; index < 10; index++) {
    const file = path.join(workspace, `fixture-${index + 1}.wav`);
    const cue = index === 9 ? `+0.15*sin(2*PI*1777*t)*between(t\\,${cueStart}\\,${cueStart + 2})` : '';
    const length = index < 9 ? regularTrack : lastTrack;
    await runFFmpeg(['-f', 'lavfi', '-i', `aevalsrc=0.10*sin(2*PI*${330 + index * 20}*t)+0.03*sin(2*PI*50*t)${cue}:s=16000:d=${length}`, file]);
    inputs.push({ file, hash: sha(await readFile(file)) });
    await sources();
    await page.locator('[data-sources-new]').first().click();
    await page.locator('#source-title').fill(trackTitle(index));
    await page.locator('#create-source').click();
    await page.locator('#source-take-file').setInputFiles(file);
    await page.locator('[data-source-take]').waitFor();
  }
  await page.locator('[data-source-tab=process]').click();
  await page.locator('[data-source-chain]').click();
  await page.locator('[data-chain-type]').selectOption('dehum');
  await page.locator('[data-chain-add]').click();
  await page.locator('[data-chain-end]').fill('3');
  await page.locator('[data-chain-preview]').click();
  const preview = page.locator('[data-chain-result] audio');
  await preview.waitFor();
  await page.locator('[data-chain-result]').getByRole('button', { name: /B ·/ }).click();
  assert.match(await preview.getAttribute('src'), /processed$/);
  await page.locator('[data-chain-save]').click();
  await page.locator('dialog[open] [data-close]').click();
  await sources();
  await page.locator('[data-sources-batch]').click();
  for (const checkbox of await page.locator('[data-batch-form] input').all()) await checkbox.check();
  await page.locator('[data-batch-form] button[type=submit]').click();
  await page.getByText('Đã tạo 10/10 version.').waitFor({ timeout: 180000 });
  await page.locator('dialog[open] [data-close]').click();
  for (let index = 0; index < 10; index++) {
    await sources();
    await page.locator('.source-card').filter({ has: page.getByRole('heading', { name: trackTitle(index), exact: true }) }).locator('[data-source-open]').click();
    await page.locator('[data-source-tab=process]').click();
    await page.locator('[data-source-version-approve]').click();
    await page.locator('.source-version-card.approved').waitFor();
  }
  await page.locator('.sidebar [data-page=albums]').click();
  await page.locator('[data-album-create] [name=title]').fill('Acceptance cue album');
  await page.locator('[data-album-create] button').click();
  for (let index = 0; index < 10; index++) {
    await page.locator('[data-album-source]').selectOption({ label: trackTitle(index) });
    await page.locator('[data-album-lock]').click();
    await page.locator('[data-track]').nth(index).waitFor();
  }
  await page.locator('[data-album-format]').selectOption('wav24');
  await page.locator('[data-album-video]').check();
  await page.locator('[data-album-preview]').check();
  await page.locator('[data-album-preview-start]').fill(String(previewStart));
  await page.locator('[data-album-preview-end]').fill(String(totalSeconds));
  const start = Date.now();
  await page.locator('[data-album-render]').click();
  await page.locator('a[download="album-preview.mp4"]').waitFor({ timeout: 900000 });
  const renderSeconds = (Date.now() - start) / 1000;
  for (const name of ['album.wav', 'album.mp4', 'album-preview.mp4', 'album-qc.json']) {
    const downloaded = page.waitForEvent('download');
    await page.locator(`a[download="${name}"]`).click();
    await (await downloaded).saveAs(path.join(output, name));
  }
  const report = JSON.parse(await readFile(path.join(output, 'album-qc.json'), 'utf8'));
  const before = await page.locator('a[download="album.wav"]').getAttribute('href');
  const finalEndpoint = before.replace(/\/audio$/, '/final');
  for (const [kind, label] of [['audio', 'Clean Master'], ['video', 'MP4']]) {
    assert.equal((await page.request.get(origin + finalEndpoint + '?kind=' + kind)).status(), 409);
    await page.locator(`[data-delivery-approve=${kind}]`).click();
    const link = page.getByRole('link', { name: `Tải ${label} đã duyệt`, exact: true });
    const download = await link.getAttribute('href');
    assert.equal((await page.request.get(origin + download, { headers: { Range: 'bytes=0-63' } })).status(), 206);
  }
  assert.equal(report.chapters.length, 10);
  assert.deepEqual(report.chapters.map(item => item.title), inputs.map((_, index) => trackTitle(index)));
  assert.equal(report.chapters.at(-1).start, finalStart);
  assert.equal(report.timelineFrames, totalSeconds * 48000);
  const results = [];
  for (const [name, expectedDuration, cueAt, quietAt] of [
    ['album.wav', totalSeconds, totalSeconds - 2.8, totalSeconds - 4],
    ['album.mp4', totalSeconds, totalSeconds - 2.8, totalSeconds - 4], ['album-preview.mp4', 5, 2.2, 1]
  ]) {
    const file = path.join(output, name);
    const actual = duration(file);
    const cue = testCue(file, cueAt);
    const quiet = testCue(file, quietAt);
    assert.ok(Math.abs(actual - expectedDuration) < .08, JSON.stringify({ name, expectedDuration, actual }));
    assert.ok(cue > .07 && quiet < .003, JSON.stringify({ name, cue, quiet }));
    const streams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
      'stream=codec_type,codec_name,width,height,start_time,duration', '-of', 'json', file], { encoding: 'utf8' })).streams;
    const audio = streams.find(stream => stream.codec_type === 'audio');
    assert.ok(audio);
    if (name.endsWith('.mp4')) {
      const video = streams.find(stream => stream.codec_type === 'video');
      assert.ok(video?.width === 1920 && video.height === 1080);
      assert.ok(Math.abs(Number(video.start_time)) < .04 && Math.abs(Number(video.duration) - expectedDuration) < .08,
        JSON.stringify({ name, video }));
      assert.ok(Math.abs(Number(audio.start_time) - Number(video.start_time)) < .04
        && Math.abs(Number(audio.duration) - Number(video.duration)) < .08, JSON.stringify({ name, streams }));
    }
    results.push({ name, duration: actual, cueAt, cueAmplitude: cue, preCueAmplitude: quiet, streams, sha256: sha(await readFile(file)) });
  }
  const { sources: storedSources } = await page.request.get(origin + '/api/sources').then(response => response.json());
  assert.equal(storedSources.length, inputs.length);
  for (const source of storedSources) {
    const record = await page.request.get(origin + '/api/sources/' + source.id).then(response => response.json());
    const index = Number(record.title.split(' ').at(-1)) - 1;
    const input = inputs[index];
    assert.equal(sha(await readFile(input.file)), input.hash);
    const storedTake = await page.request.get(origin + record.takes[0].url);
    assert.ok(storedTake.ok());
    assert.equal(sha(await storedTake.body()), input.hash);
  }
  const karaoke = path.join(output, 'karaoke-regression.mp4');
  const pcmPath = path.join(workspace, 'karaoke.f32');
  await runFFmpeg(['-i', inputs[0].file, '-t', '2', '-f', 'f32le', pcmPath]);
  const project = createProject({ title: 'Karaoke fixture', lyrics: 'Một hai ba', mode: 'karaoke' });
  project.duration = 2;
  project.lines[0].start = 0;
  project.lines[0].end = 1;
  const signal = new AbortController().signal;
  await renderVideo({ project, audioTracks: [{ path: inputs[0].file, gain: 1 }], pcmPath, outputPath: karaoke, start: 0, end: 1, resolution: 360, fps: 12, origin }, () => {}, signal);
  const [short] = await cutShorts({ inputPath: karaoke, outputDir: output, segments: [{ start: 0, end: .6, aspect: '9:16' }], runFFmpeg, signal });
  for (const file of [karaoke, path.join(output, short.filename)]) await runFFmpeg(['-i', file, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-']);
  assert.deepEqual(errors, []);
  const approvalReport = await page.request.get(origin + before.replace(/\/audio$/, '/qc')).then(response => response.json());
  for (const kind of ['audio', 'video']) assert.equal(approvalReport.approvals[kind].sha256, report.delivery[kind].sha256);
  const summary = { outputs: results, renderSeconds, approvals: approvalReport.approvals, fixture: `9×${regularTrack} s + ${lastTrack} s, with 1777 Hz cue at ${totalSeconds - 3}–${totalSeconds - 1} s`,
    timelineFrames: report.timelineFrames, unchangedInputCount: inputs.length, karaoke: duration(karaoke), short: duration(path.join(output, short.filename)) };
  await writeFile(path.join(output, 'acceptance.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await browser?.close();
  app.kill();
  await appExit;
  await rm(workspace, { recursive: true, force: true });
}
