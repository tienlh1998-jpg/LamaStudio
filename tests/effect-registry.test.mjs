import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { effectSchemas, normalizeSteps } from '../backend/effect-registry.mjs';
import { renderVersion } from '../backend/source-tools.mjs';
import { runFFmpeg } from '../backend/render.mjs';

test('each effect renders a stereo fixture with its registered defaults', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-effects-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const takePath = path.join(root, 'take.wav');
  await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=2', '-ac', '2', '-c:a', 'pcm_s24le', takePath]);
  const original = await readFile(takePath);
  for (const schema of effectSchemas()) {
    await t.test(schema.type, async () => {
      const profileId = '01234567-89ab-cdef-0123-456789abcdef';
      const referenceProfiles = new Map([[profileId, { bands: [{ center: 125, db: -10 }, { center: 8000, db: -30 }] }]]);
      const steps = [{ type: schema.type, ...(schema.type === 'matchEq' ? { profileId } : {}) }];
      const outputPath = path.join(root, `${schema.type}.wav`);
      await renderVersion({ takePath, steps, outputPath, workDir: path.join(root, schema.type), referenceProfiles, runFFmpeg });
      const output = await readFile(outputPath);
      assert.ok(output.length > 1000);
      assert.equal(output.toString('ascii', 0, 4), 'RIFF');
    });
  }
  const outputPath = path.join(root, 'bypass.wav');
  const args = { takePath, steps: [{ type: 'gain', gain: 15, enabled: false }], outputPath, workDir: path.join(root, 'bypass'), runFFmpeg };
  await renderVersion(args);
  const inputPcm = path.join(root, 'bypass-input.pcm');
  const outputPcm = path.join(root, 'bypass-output.pcm');
  await Promise.all([[takePath, inputPcm], [outputPath, outputPcm]].map(([input, output]) =>
    runFFmpeg(['-i', input, '-f', 's24le', output])
  ));
  assert.deepEqual(await readFile(outputPcm), await readFile(inputPcm));
  await assert.rejects(renderVersion(args), { code: 'EEXIST' });
  assert.deepEqual(await readFile(takePath), original);
});

test('invalid parameters and unsupported schema versions fail validation', () => {
  assert.throws(() => normalizeSteps([{ type: 'gain', gain: '0,anull' }]), { status: 400 });
  assert.throws(() => normalizeSteps([{ type: 'gain', gain: 99 }]), { status: 400 });
  assert.throws(() => normalizeSteps([{ type: 'gain', schemaVersion: 2 }]), { status: 400 });
});

test('de-hum attenuates mains hum while retaining the fixture tone', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-hum-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const takePath = path.join(root, 'take.wav');
  const outputPath = path.join(root, 'restored.wav');
  await runFFmpeg(['-f', 'lavfi', '-i', 'aevalsrc=0.1*sin(2*PI*50*t)+0.15*sin(2*PI*440*t):s=48000:d=3', takePath]);
  await renderVersion({ takePath, steps: [{ type: 'dehum', frequency: 50, depth: 12 }],
    outputPath, workDir: path.join(root, 'work'), runFFmpeg });
  async function spectrum(filename, name) {
    const pcm = path.join(root, name);
    await runFFmpeg(['-ss', '1', '-i', filename, '-t', '1', '-f', 'f32le', pcm]);
    const bytes = await readFile(pcm);
    return [50, 440].map(frequency => {
      let sum = 0;
      for (let index = 0; index < bytes.length / 4; index++) {
        sum += bytes.readFloatLE(index * 4) * Math.sin(2 * Math.PI * frequency * index / 48000);
      }
      return Math.abs(sum);
    });
  }
  const before = await spectrum(takePath, 'before');
  const after = await spectrum(outputPath, 'after');
  assert.ok(20 * Math.log10(after[0] / before[0]) < -10);
  assert.ok(Math.abs(20 * Math.log10(after[1] / before[1])) < .25);
});

test('regional gain preserves the dry samples and duration outside a tapered edit', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-region-effect-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const takePath = path.join(root, 'take.wav');
  const outputPath = path.join(root, 'version.wav');
  await runFFmpeg(['-f', 'lavfi', '-i', 'aevalsrc=0.2:s=48000:d=3', '-c:a', 'pcm_s24le', takePath]);
  await renderVersion({ takePath, steps: [{ type: 'gain', gain: -12, region: { start: 1, end: 2 } }],
    outputPath, workDir: path.join(root, 'work'), runFFmpeg });
  const pcm = path.join(root, 'out.f32');
  await runFFmpeg(['-i', outputPath, '-f', 'f32le', pcm]);
  const bytes = await readFile(pcm);
  const sample = frame => bytes.readFloatLE(frame * 4);
  assert.equal(bytes.length, 3 * 48000 * 4);
  const original = sample(24000);
  assert.equal(sample(120000), original);
  assert.ok(Math.abs(sample(72000) - original * 10 ** (-12 / 20)) < .00001);
  assert.ok(sample(48000) > sample(48120) && sample(48120) > sample(48480));
  assert.ok(sample(95400) < sample(95880) && sample(95880) < sample(96480));
});
