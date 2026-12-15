import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, utimes, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import ffmpeg from '../backend/ffmpeg-runtime.mjs';
import { ProjectStore } from '../backend/project-store.mjs';
import { SourceStore, normalizeSteps } from '../backend/source-store.mjs';
import { renderVersion } from '../backend/source-tools.mjs';
import { storageReport, cleanStorage } from '../backend/storage.mjs';
import { processDenoise } from '../backend/audio-filters.mjs';
import { runFFmpeg } from '../backend/render.mjs';
import { createProject } from '../src/store.js';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'minh-am-reliability-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { mediaRoot: path.join(root, 'media'), jobsRoot: path.join(root, 'jobs'), importsRoot: path.join(root, 'imports'), projectStore: new ProjectStore(root, path.join(root, 'machine')) };
  await mkdir(options.mediaRoot, { recursive: true });
  return { root, options, sourceStore: new SourceStore(root) };
}
async function exists(filename) { try { await access(filename); return true; } catch { return false; } }
async function asset(options) {
  const id = randomUUID(); const filename = path.join(options.mediaRoot, id + '.bin');
  await writeFile(filename, 'isolated test media');
  await writeFile(path.join(options.mediaRoot, id + '.json'), JSON.stringify({ id, name: 'fixture.wav', type: 'audio/wav' }));
  const old = new Date(Date.now() - 60 * 60 * 1000); await utimes(filename, old, old);
  return id;
}

test('media cleanup protects every asset role retained by a project backup', async t => {
  const { options } = await fixture(t); const project = createProject({ title: 'Backup protection' });
  const oldAssets = await Promise.all(Array.from({ length: 5 }, () => asset(options)));
  [project.audioAsset, project.backgroundAsset, project.backgroundAudioAsset] = oldAssets;
  project.backgroundSlides = [{ id: randomUUID(), asset: oldAssets[3], name: 'slide', duration: 208 }];
  project.overlay = { ...project.overlay, type: 'image', asset: oldAssets[4] };
  const original = await options.projectStore.save(project, null, 'manual');
  project.audioAsset = await asset(options); project.backgroundAsset = ''; project.backgroundAudioAsset = ''; project.backgroundSlides = []; project.overlay.asset = '';
  const current = await options.projectStore.save(project, original.revision, 'manual'); const unused = await asset(options);
  const report = await storageReport(options); assert.deepEqual(report.media.orphans.map(item => item.id), [unused]);
  await cleanStorage({ media: true }, options);
  for (const id of oldAssets) assert.equal(await exists(path.join(options.mediaRoot, id + '.bin')), true);
  assert.equal(await exists(path.join(options.mediaRoot, unused + '.bin')), false);
  const restored = await options.projectStore.restore(project.id, original.revision, current.revision);
  assert.equal(restored.project.audioAsset, oldAssets[0]);
});

test('unreadable project backup blocks media deletion', async t => {
  const { options } = await fixture(t); const project = createProject();
  await options.projectStore.save(project, null, 'manual'); const id = await asset(options);
  const name = (await options.projectStore.backupNames(project.id))[0];
  await writeFile(path.join(options.projectStore.folder(project.id), 'backups', name), '{broken');
  assert.ok((await storageReport(options)).projectWarnings > 0);
  await assert.rejects(cleanStorage({ media: true }, options), /bản dự phòng/);
  assert.equal(await exists(path.join(options.mediaRoot, id + '.bin')), true);
});

test('shorts remain video after restart and survive audio-only cleanup', async t => {
  const { options } = await fixture(t); const folders = {};
  for (const [key, names] of Object.entries({ short: ['short-1.mp4', 'short-2.mp4'], video: ['video.mp4'], audio: ['cleaned.wav'] })) {
    const folder = path.join(options.jobsRoot, randomUUID()); folders[key] = folder; await mkdir(folder, { recursive: true });
    for (const name of names) await writeFile(path.join(folder, name), 'isolated result');
  }
  const report = await storageReport(options); assert.equal(report.jobs.video.count, 2); assert.equal(report.jobs.audio.count, 1);
  await cleanStorage({ audioJobs: true }, options);
  assert.equal(await exists(folders.audio), false); assert.equal(await exists(folders.short), true); assert.equal(await exists(folders.video), true);
  const result = await cleanStorage({ videoOlderThanDays: 0 }, options); assert.equal(result.videoJobs.removed, 2);
});

test('running short is preserved by video cleanup', async t => {
  const { options } = await fixture(t); const id = randomUUID(); const folder = path.join(options.jobsRoot, id);
  await mkdir(folder, { recursive: true }); await writeFile(path.join(folder, 'short-1.mp4'), 'partial');
  await cleanStorage({ videoOlderThanDays: 0 }, { ...options, activeJob: id, jobs: new Map([[id, { type: 'short', state: 'running' }]]) });
  assert.equal(await exists(folder), true);
});

test('source metadata recovers latest saved revision and preserves damaged metadata', async t => {
  const { sourceStore: store } = await fixture(t); let source = await store.create({ title: 'Original' });
  source = await store.save(source.id, { title: 'Latest title' }, source.revision);
  await writeFile(store.sourceFile(source.id), '{broken');
  const recovered = await store.read(source.id); assert.equal(recovered.title, 'Latest title'); assert.equal(recovered.recovered, true);
  const listing = await store.list(); assert.equal(listing.sources[0].recovered, true); assert.deepEqual(listing.warnings, []);
  await assert.rejects(store.restore(source.id, source.revision - 1), error => error.status === 409);
  const restored = await store.restore(source.id, source.revision); assert.equal(restored.recovered, false); assert.equal(restored.revision, source.revision + 1);
  assert.equal(await readFile(path.join(store.folder(source.id), 'source.damaged.json'), 'utf8'), '{broken');
});

test('source without a valid recovery snapshot stays visible as a warning', async t => {
  const { sourceStore: store } = await fixture(t); const source = await store.create({ title: 'Legacy source' });
  await rm(store.backupFile(source.id));
  assert.equal((await store.read(source.id)).title, 'Legacy source');
  await store.list(); assert.equal(await exists(store.backupFile(source.id)), true);
  await store.save(source.id, { notes: 'Create recovery snapshot on next edit' }, source.revision);
  assert.equal(await exists(store.backupFile(source.id)), true);
  await writeFile(store.sourceFile(source.id), '{broken'); await writeFile(store.backupFile(source.id), '{broken');
  const listing = await store.list(); assert.equal(listing.sources.length, 0); assert.equal(listing.warnings[0].id, source.id);
  assert.match(listing.warnings[0].message, /vẫn được giữ nguyên/);
});

test('source recovery snapshot does not resurrect a deleted take', async t => {
  const { sourceStore: store } = await fixture(t); let source = await store.create({ title: 'Deletion' }); const takeId = randomUUID();
  const take = { id: takeId, file: `takes/${takeId}.wav`, name: 'Deleted take' };
  source = await store.addTake(source.id, take); await mkdir(path.join(store.folder(source.id), 'takes')); await writeFile(store.takePath(source.id, take), 'audio');
  source = await store.deleteTake(source.id, takeId, source.revision); await writeFile(store.sourceFile(source.id), '{broken');
  assert.deepEqual((await store.read(source.id)).takes, []);
});

test('recovery snapshot checksum detects modified metadata', async t => {
  const { sourceStore: store } = await fixture(t); const source = await store.create({ title: 'Checksum' });
  const snapshot = JSON.parse(await readFile(store.backupFile(source.id), 'utf8')); snapshot.record.title = 'Tampered';
  await writeFile(store.backupFile(source.id), JSON.stringify(snapshot)); await writeFile(store.sourceFile(source.id), '{broken');
  await assert.rejects(store.read(source.id), error => error.status === 422);
});

test('zero denoise produces unchanged PCM samples instead of failing FFmpeg', async t => {
  const { root } = await fixture(t); const input = path.join(root, 'tone.wav'); const output = path.join(root, 'zero.wav');
  const generated = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', input], { windowsHide: true });
  assert.equal(generated.status, 0, generated.stderr.toString());
  await processDenoise({ inputPath: input, outputPath: output, strength: 0, runFFmpeg, signal: new AbortController().signal });
  const pcm = filename => { const value = spawnSync(ffmpeg, ['-v', 'error', '-i', filename, '-f', 's16le', '-'], { windowsHide: true }); assert.equal(value.status, 0); return value.stdout; };
  assert.deepEqual(pcm(output), pcm(input));
});

test('very small nonzero denoise strength uses a supported filter parameter', async () => {
  let args;
  await processDenoise({ inputPath: 'input.wav', outputPath: 'output.wav', strength: .001, runFFmpeg: async value => { args = value; } });
  assert.match(args[args.indexOf('-af') + 1], /^afftdn=nr=0\.01:/);
});

test('source repair reduces targeted frequencies and leaves a zero-strength version unchanged', async t => {
  const { root } = await fixture(t);
  const input = path.join(root, 'mix.wav');
  const frequencies = [440, 3200, 6500];
  const expression = frequencies.map(hz => `0.2*sin(2*PI*${hz}*t)`).join('+');
  await runFFmpeg(['-y', '-f', 'lavfi', '-i', `aevalsrc=${expression}:s=48000:d=0.5`, '-ac', '2', '-c:a', 'pcm_s24le', input]);
  const original = await readFile(input);
  const whistle = { type: 'deharsh', mode: 'whistle', strength: 1, frequency: 6500 };
  assert.throws(() => normalizeSteps([{ ...whistle, frequency: 14001 }]), /tần số/i);
  const variants = [
    ['whistle', whistle, [1, 1, .25]],
    ['soften', { type: 'deharsh', mode: 'soften', strength: 1 }, [1, .70, .63]],
    ['zero', { ...whistle, strength: 0 }, [1, 1, 1]]
  ];
  for (const [name, step, expected] of variants) {
    const output = path.join(root, `${name}.wav`);
    await renderVersion({ takePath: input, steps: normalizeSteps([step]), outputPath: output, workDir: path.join(root, name), runFFmpeg });
    const pcm = spawnSync(ffmpeg, ['-v', 'error', '-i', output, '-f', 'f32le', '-'], { windowsHide: true });
    assert.equal(pcm.status, 0, pcm.stderr.toString());
    for (const [index, hz] of frequencies.entries()) {
      let real = 0;
      let imaginary = 0;
      for (let frame = 4800; frame < 19200; frame++) {
        const sample = pcm.stdout.readFloatLE(frame * 8);
        const phase = 2 * Math.PI * hz * frame / 48000;
        real += sample * Math.cos(phase);
        imaginary += sample * Math.sin(phase);
      }
      const ratio = 2 * Math.hypot(real, imaginary) / 14400 / (.2 / Math.sqrt(2));
      assert.ok(Math.abs(ratio - expected[index]) < .05, `${name} at ${hz} Hz: ${ratio}`);
    }
  }
  assert.deepEqual(await readFile(input), original);
});
