import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runFFmpeg } from '../backend/render.mjs';
import { normalizeSteps } from '../backend/effect-registry.mjs';
import { precisionSafety } from '../backend/precision-safety.mjs';
import { detectPersistentTones } from '../backend/tonal-detection.mjs';
import { execFileSync } from 'node:child_process';
import ffmpeg from '../backend/ffmpeg-runtime.mjs';

test('precision EQ preserves the normal EQ bound and models stable Q=200 across rates', () => {
  const step = { type: 'precisionTonalRepair', frequency: 850, q: 200, gain: -3 };
  for (const q of [NaN, Infinity, 201]) assert.throws(() => normalizeSteps([{ ...step, q }]));
  assert.throws(() => normalizeSteps([{ ...step, gain: -7 }]));
  assert.throws(() => normalizeSteps([{ ...step, type: 'parametricEq' }]));
  assert.throws(() => precisionSafety({ ...step, frequency: 4000 }, 8000));
  for (const rate of [8000, 44100, 48000, 96000, 192000]) {
    const result = precisionSafety(step, rate);
    assert.ok(result.poleRadius < 1);
    assert.ok(Math.abs(result.response[3].gainDb + 3) < .01);
    assert.ok(result.impulse.tailPeak > 0);
  }
});

test('bounded tonal scan reaches the end and leaves harmonic origin unknown', async t => {
  const work = await mkdtemp(path.join(tmpdir(), 'lama-tonal-test-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const input = path.join(work, 'tones.wav');
  await runFFmpeg(['-f', 'lavfi', '-i',
    'aevalsrc=0.1*sin(2*PI*611*t)+0.05*sin(2*PI*1222*t)|0.04*sin(2*PI*611*t):s=16000:d=68', input]);
  const result = await detectPersistentTones(input);
  const fundamental = result.components.find(component => Math.abs(component.frequency - 611) < .5);
  assert.equal(result.coveredSeconds, 68);
  assert.ok(fundamental.persistence > .9);
  assert.ok(fundamental.leftMinusRightDb > 6);
  assert.equal(fundamental.origin, 'UNKNOWN');
  assert.equal(fundamental.regions[0].end, 68);
});

test('silence, broadband noise and a drifting tone produce no persistent component', async t => {
  const work = await mkdtemp(path.join(tmpdir(), 'lama-tonal-negative-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  for (const [name, filter] of [
    ['silence', 'anullsrc=r=16000:cl=stereo:d=8'],
    ['noise', 'anoisesrc=r=16000:d=8:seed=123'],
    ['drift', 'aevalsrc=0.1*sin(2*PI*(500*t+10*t*t)):s=16000:d=8']
  ]) {
    const input = path.join(work, name + '.wav');
    await runFFmpeg(['-f', 'lavfi', '-i', filter, input]);
    const result = await detectPersistentTones(input);
    assert.equal(result.components.length, 0, name);
  }
});

test('precision region keeps the dry exterior and the difference monitor preserves frame count', async t => {
  const { renderVersion } = await import('../backend/source-tools.mjs');
  const { renderDifference } = await import('../backend/difference-monitor.mjs');
  const { readFile } = await import('node:fs/promises');
  const work = await mkdtemp(path.join(tmpdir(), 'lama-precision-region-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const source = path.join(work, 'original.wav');
  await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=611:r=16000:d=4', '-c:a', 'pcm_s24le', source]);
  const original = await readFile(source);
  const processed = path.join(work, 'filtered.wav');
  const signal = new AbortController().signal;
  await renderVersion({ takePath: source, steps: [{ type: 'precisionTonalRepair', frequency: 611, q: 200,
    gain: -3, region: { start: 1, end: 3 } }], outputPath: processed, workDir: path.join(work, 'render'), signal, runFFmpeg });
  const delta = path.join(work, 'difference.wav');
  const stats = await renderDifference({ source, processed, sampleRate: 16000, channels: 1, workDir: work, outputPath: delta, signal, runFFmpeg });
  assert.equal(stats.frames, 64000);
  assert.equal(stats.alignment.lagSamples, 0);
  assert.ok(stats.peakDbfs < -25);
  const dry = path.join(work, 'dry.raw');
  await runFFmpeg(['-i', delta, '-t', '0.9', '-f', 'f32le', dry]);
  assert.ok((await readFile(dry)).every(byte => byte === 0));
  assert.deepEqual(await readFile(source), original);
});

test('precision restoration retains an isolated transient at 44.1, 48 and 96 kHz', async t => {
  const { renderVersion } = await import('../backend/source-tools.mjs');
  const work = await mkdtemp(path.join(tmpdir(), 'lama-transient-matrix-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  for (const rate of [44100, 48000, 96000]) {
    const source = path.join(work, `source-${rate}.wav`);
    const output = path.join(work, `output-${rate}.wav`);
    await runFFmpeg(['-f', 'lavfi', '-i', `aevalsrc=if(eq(n\\,${rate / 2})\\,0.8\\,0):s=${rate}:d=1`,
      '-c:a', 'pcm_s24le', source], signal);
    await renderVersion({ takePath: source, steps: [{ type: 'precisionTonalRepair', frequency: 850, q: 200, gain: -3 }],
      outputPath: output, workDir: path.join(work, String(rate)), signal, runFFmpeg });
    const decode = file => execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'f32le', '-']);
    const original = decode(source), rendered = decode(output);
    assert.equal(rendered.length, rate * 4);
    assert.deepEqual(decode(source), original);
    const transient = (rate / 2) * 4;
    assert.equal(rendered.subarray(0, transient).some(byte => byte !== 0), false);
    assert.ok(Math.abs(rendered.readFloatLE(transient) - original.readFloatLE(transient)) < .001);
    let peakTail = 0;
    for (let i = transient + 4; i < rendered.length; i += 4) peakTail = Math.max(peakTail, Math.abs(rendered.readFloatLE(i)));
    assert.ok(peakTail > 0 && peakTail < .001, String(peakTail));
  }
});
