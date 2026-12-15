import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { albumTimeline, renderAlbum, renderAlbumVideo } from '../backend/album-studio.mjs';
import { runFFmpeg } from '../backend/render.mjs';

test('album timeline validates crossfades and computes chapter frames', () => {
  const tracks = [
    { id: 'a', title: 'A', frames: 48000, gap: 0, crossfade: .25, fadeIn: .1, fadeOut: .1 },
    { id: 'b', title: 'B', frames: 48000, gap: .125, crossfade: 0, fadeIn: 0, fadeOut: 0 },
    { id: 'c', title: 'C', frames: 48000, gap: 0, crossfade: 0, fadeIn: 0, fadeOut: 0 }
  ];
  assert.deepEqual(albumTimeline(tracks).map(item => item.startFrame), [0, 36000, 90000]);
  assert.throws(() => albumTimeline([{ ...tracks[0], crossfade: 1 }, ...tracks.slice(1)]), { status: 400 });
});

test('streams a ten-track 30-minute album with sample-derived chapter times', { timeout: 120000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-album-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'fixture.wav');
  await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=440:r=8000:d=182', '-c:a', 'pcm_s16le', source]);
  const tracks = Array.from({ length: 10 }, (_, index) => ({
    id: String(index), title: `Track ${index + 1}`, gap: index % 2 ? 0 : .5,
    crossfade: index % 2 ? .25 : 0, fadeIn: .1, fadeOut: .1, targetLufs: null
  }));
  const outputPath = path.join(root, 'album.flac');
  const report = await renderAlbum({
    album: { id: 'test', revision: 1, title: 'Fixture album', artist: 'Fixture', tracks },
    scope: { dataRoot: root, audio: () => source }, workDir: path.join(root, 'work'), outputPath,
    edition: 'clean', format: 'flac', signal: new AbortController().signal, runFFmpeg, progress: () => {}
  });
  assert.deepEqual(report.chapters.map(item => item.title), tracks.map(item => item.title));
  assert.equal(report.timelineFrames, (182 * 10 + .5 * 5 - .25 * 4) * 48000);
  assert.ok(report.qc.duration >= 1800 && report.qc.duration < 2700);
  assert.ok((await stat(outputPath)).size > 1000);
});

test('renders 1080p album video with reactive audio and chapter titles', { timeout: 30000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-album-video-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const audioPath = path.join(root, 'audio.wav');
  const outputPath = path.join(root, 'album.mp4');
  const backgroundPath = path.join(root, 'cover.png');
  await runFFmpeg(['-f', 'lavfi', '-i', 'color=navy:s=640x360', '-frames:v', '1', '-threads', '1', '-update', '1', backgroundPath]);
  await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=440:r=16000:d=2', audioPath]);
  await renderAlbumVideo({
    album: { title: 'Minh Âm', artist: 'Fixture' }, report: {
      chapters: [{ index: 1, title: 'Opening', start: 0, end: 1 }, { index: 2, title: 'Closing', start: 1, end: 2 }]
    },
    audioPath, outputPath, backgroundPath, workDir: root, signal: new AbortController().signal, runFFmpeg, progress: () => {}
  });
  assert.ok((await stat(outputPath)).size > 1000);
  await runFFmpeg(['-i', outputPath, '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-']);
});
