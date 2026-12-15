import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runFFmpeg } from '../backend/render.mjs';
import { renderVersion, quickMetrics } from '../backend/source-tools.mjs';
import { SourceStore } from '../backend/source-store.mjs';
import { AlbumStore, renderAlbum } from '../backend/album-studio.mjs';

test('TEST-LAMA-004: order, bypass, cancellation and immutable source', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-effect-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.wav');
  await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=440:r=44100:d=3', '-af', 'volume=12dB', '-c:a', 'pcm_s24le', source]);
  const before = await readFile(source);
  const gain = { type: 'gain', gain: 8 };
  const limiter = { type: 'limiter', ceiling: -8 };
  const render = async (name, steps, signal) => {
    const outputPath = path.join(root, name + '.wav');
    await renderVersion({ takePath: source, outputPath, workDir: path.join(root, name), steps, signal, runFFmpeg });
    return quickMetrics(outputPath);
  };
  const limited = await render('gain-first', [gain, limiter]);
  const boosted = await render('limiter-first', [limiter, gain]);
  assert.ok(boosted.truePeakDb - limited.truePeakDb > 5);
  const bypass = await render('disabled', [{ ...gain, enabled: false }, { ...limiter, enabled: false }]);
  assert.equal(bypass.duration, 3);
  assert.deepEqual(await readFile(source), before);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(render('cancel', [gain], cancel.signal), { name: 'AbortError' });
  await assert.rejects(readFile(path.join(root, 'cancel.wav')), { code: 'ENOENT' });
});

test('draft roster stays separate from version locks and guards rendering', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-draft-roster-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceStore = new SourceStore(root);
  const albums = new AlbumStore(root, sourceStore);
  const source = await sourceStore.create({ title: 'QA take' });
  const take = await sourceStore.allocateTake(source.id, '.wav');
  await sourceStore.addTake(source.id, { id: take.takeId, file: take.relativeFile, name: 'sample.wav', type: 'audio/wav' });
  const album = await albums.create({ title: 'QA draft' });
  const request = { revision: album.revision, tracks: [{ sourceId: source.id, takeId: take.takeId }] };
  const saved = await albums.updateDraft(album.id, request);
  assert.equal(saved.draftTracks[0].takeId, take.takeId);
  assert.deepEqual(saved.tracks, []);
  await assert.rejects(albums.updateDraft(album.id, request), { status: 409 });
  await assert.rejects(renderAlbum({ album: saved }), { status: 409 });
});

test('TEST-LAMA-006/007/008: locked clean dynamics and separately measured Radio Edition', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-master-qa-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inputs = [];
  for (const gain of [0, -5]) {
    const file = path.join(root, `source-${gain}.wav`);
    await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=440:r=48000:d=5', '-af', `volume=${gain}dB`, '-ac', '2', '-c:a', 'pcm_s24le', file]);
    inputs.push(file);
  }
  const album = { id: 'fixture', revision: 1, title: 'QA Master', artist: 'Fixture', tracks: inputs.map((_, index) => ({
    id: String(index), title: String(index), targetLufs: null, crossfade: 0, gap: 0, fadeIn: 0, fadeOut: 0
  })) };
  const scope = { dataRoot: root, audio: (_, id) => inputs[Number(id)] };
  const signal = new AbortController().signal;
  const options = { album, scope, signal, runFFmpeg, progress: () => {} };
  const rejected = path.join(root, 'no-space.wav');
  await assert.rejects(renderAlbum({ ...options, workDir: path.join(root, 'no-space-work'), outputPath: rejected,
    edition: 'clean', format: 'wav24', diskStats: async () => ({ bavail: 1, bsize: 4096 })
  }), { status: 429, message: 'Insufficient workspace disk space.' });
  await assert.rejects(readFile(rejected), { code: 'ENOENT' });
  const cleanPath = path.join(root, 'clean.wav');
  const clean = await renderAlbum({ ...options, workDir: path.join(root, 'clean-work'), outputPath: cleanPath, edition: 'clean', format: 'wav24' });
  const cleanSnapshot = await readFile(cleanPath);
  const radioPath = path.join(root, 'radio.flac');
  const radio = await renderAlbum({ ...options, workDir: path.join(root, 'radio-work'), outputPath: radioPath, edition: 'radio', format: 'flac', radio: { targetLufs: -16, truePeak: -1.5, steps: [{ type: 'highpass', frequency: 30 }] } });
  assert.deepEqual(await readFile(cleanPath), cleanSnapshot);
  assert.equal(clean.timelineFrames, 480000);
  assert.equal(radio.timelineFrames, 480000);
  assert.equal(radio.radio.steps[0].type, 'highpass');
  assert.ok(Math.abs(clean.tracks[0].after.lufs - clean.tracks[1].after.lufs - 5) <= .2);
  const verified = await quickMetrics(radioPath, signal);
  assert.equal(radio.radio.filterDiagnostic.normalization, 'linear');
  assert.equal(radio.radio.correction.status, 'applied');
  assert.equal(radio.radio.approvalState, 'audition');
  assert.equal(radio.radio.validation, 'TECHNICAL_PASS');
  assert.ok(Math.abs(verified.lufs + 16) <= .5);
  assert.ok(verified.truePeakDb <= -1.5);
  assert.equal(radio.radio.independentCheck.frames, 480000);
  assert.equal(radio.radio.independentCheck.channels, 2);
  assert.equal(radio.radio.independentCheck.sampleRate, 48000);
  t.diagnostic(JSON.stringify(radio.radio));
});

test('Radio rejects unmeasurable silence and holds the peak ceiling on a transient fixture', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-radio-gates-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  for (const [name, filter] of [
    ['silence', 'anullsrc=r=44100:cl=mono:d=10'],
    ['impulse', 'aevalsrc=0.12*sin(2*PI*440*t)+if(eq(n\\,220000)\\,0.93\\,0):s=44100:d=10']
  ]) {
    const source = path.join(root, `${name}.wav`);
    await runFFmpeg(['-f', 'lavfi', '-i', filter, '-c:a', 'pcm_s24le', source], signal);
    const original = await readFile(source);
    const album = { id: name, revision: 1, title: name, artist: 'Fixture',
      tracks: [{ id: name, title: name, targetLufs: null, crossfade: 0, gap: 0, fadeIn: 0, fadeOut: 0 }] };
    const outputPath = path.join(root, `${name}-radio.wav`);
    const { radio, qc } = await renderAlbum({ album, scope: { dataRoot: root, audio: () => source }, outputPath,
      workDir: path.join(root, `${name}-work`), edition: 'radio', format: 'wav24', signal, runFFmpeg, progress() {} });
    assert.deepEqual(await readFile(source), original);
    assert.equal(qc.frames, 480000);
    assert.equal(radio.independentCheck.channels, 2);
    assert.equal(radio.independentCheck.sampleRate, 48000);
    assert.equal(radio.approvalState, 'audition');
    if (name === 'silence') {
      assert.equal(radio.validation, 'TECHNICAL_BLOCK');
      assert.equal(radio.correction.status, 'skipped');
      assert.equal(radio.filterDiagnostic, null);
    } else {
      assert.ok(radio.baseline.truePeakDb >= -2, JSON.stringify(radio));
      assert.ok(qc.truePeakDb <= -1.5 || radio.validation === 'TECHNICAL_BLOCK');
      if (radio.correction.status === 'applied') {
        assert.ok(radio.baseline.truePeakDb + radio.correction.gainDb <= -1.6);
      }
    }
    t.diagnostic(JSON.stringify({ name, qc, radio }));
  }
});
