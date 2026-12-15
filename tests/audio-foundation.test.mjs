import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import { masterAudio } from '../backend/audio-master.mjs';
import { analyzeAudio } from '../backend/audio-analysis.mjs';

async function fixture(t, source, channels = 1) {
  const folder = await mkdtemp(path.join(tmpdir(), 'lama-master-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const inputPath = path.join(folder, 'input.wav');
  const outputPath = path.join(folder, 'output.wav');
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', source, '-ac', String(channels), inputPath]);
  return { inputPath, outputPath, folder };
}

async function digest(filename) {
  return createHash('sha256').update(await readFile(filename)).digest('hex');
}

test('mastering measures and renders the entire long mono input without changing its hash', async t => {
  const { inputPath, outputPath } = await fixture(t, 'sine=f=440:r=16000:d=601');
  const beforeHash = await digest(inputPath);
  const result = await masterAudio({ inputPath, outputPath, targetLufs: -16 });
  const pcm = execFileSync(ffmpeg, ['-v', 'error', '-i', outputPath, '-f', 's8', '-'], { maxBuffer: 12_000_000 });
  assert.equal(pcm.length, 601 * 16000);
  assert.equal(result.sampleRate, 16000);
  assert.ok(['linear', 'dynamic'].includes(result.normalization));
  assert.equal(result.withinTarget, true);
  assert.equal(await digest(inputPath), beforeHash);
});

test('analysis identifies separate full-file and sampled coverage beyond 600 seconds', async t => {
  const { inputPath, folder } = await fixture(t, 'sine=f=440:r=8000:d=602');
  const report = await analyzeAudio({ inputPath, outputDir: folder });
  assert.equal(report.coverage.fullFile.end, 602);
  assert.equal(report.coverage.sampled.ranges.at(-1).end, 602);
  assert.equal(report.coverage.spectrogram?.end, 60);
});

test('mastering preserves stereo and publishes no file on cancellation or silence', async t => {
  const { inputPath, outputPath, folder } = await fixture(t, 'sine=f=440:r=44100:d=2', 2);
  const result = await masterAudio({ inputPath, outputPath, targetLufs: null });
  const pcm = execFileSync(ffmpeg, ['-v', 'error', '-i', outputPath, '-f', 's8', '-']);
  assert.equal(pcm.length, 2 * 44100 * 2);
  assert.equal(result.targetLufs, null);
  const controller = new AbortController();
  await assert.rejects(masterAudio({
    inputPath, outputPath: path.join(folder, 'cancelled.wav'), signal: controller.signal,
    onProgress: value => { if (value === 95) controller.abort(); }
  }));
  assert.deepEqual((await readdir(folder)).sort(), ['input.wav', 'output.wav']);

  const silent = await fixture(t, 'anullsrc=r=16000:cl=mono:d=2');
  await assert.rejects(masterAudio(silent));
  assert.deepEqual(await readdir(silent.folder), ['input.wav']);
});

test('mastering encodes each requested format and refuses to replace an existing output', async t => {
  const { inputPath, folder } = await fixture(t, 'sine=f=440:r=44100:d=2');
  for (const format of ['wav16', 'wav24', 'wavFloat32', 'flac']) {
    const outputPath = path.join(folder, format);
    const result = await masterAudio({ inputPath, outputPath, format, targetLufs: -16 });
    assert.equal(result.withinTarget, true);
    const beforeHash = await digest(outputPath);
    await assert.rejects(masterAudio({ inputPath, outputPath, format }), { code: 'EEXIST' });
    assert.equal(await digest(outputPath), beforeHash);
  }
});
