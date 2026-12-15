import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renderAlbum } from '../backend/album-studio.mjs';
import { audioChecksum } from '../backend/audit-log.mjs';
import ffmpeg from '../backend/ffmpeg-runtime.mjs';
import { runFFmpeg } from '../backend/render.mjs';

const output = path.resolve(process.argv[2] ?? 'exports/rc-qa/followup-radio');
assert.ok(path.relative(path.resolve('exports'), output).split(path.sep)[0] !== '..');
await mkdir(output, { recursive: true });
const signal = new AbortController().signal;
const evidence = [];
for (const seconds of [10, 125]) {
  const inputs = [];
  for (const [index, gain] of [0, -5].entries()) {
    const file = path.join(output, `source-${seconds}-${index}.wav`);
    await runFFmpeg(['-n', '-f', 'lavfi', '-i', `sine=f=440:r=48000:d=${seconds / 2}`,
      '-af', `volume=${gain}dB`, '-ac', '2', '-c:a', 'pcm_s24le', file], signal);
    inputs.push(file);
  }
  const album = { id: 'fixture', revision: 1, title: 'QA', artist: 'Fixture',
    tracks: inputs.map((_, index) => ({ id: String(index), title: String(index), targetLufs: null,
      crossfade: 0, gap: 0, fadeIn: 0, fadeOut: 0 })) };
  const file = path.join(output, `radio-${seconds}.flac`);
  const sourceHashes = await Promise.all(inputs.map(audioChecksum));
  const report = await renderAlbum({ album, scope: { dataRoot: output, audio: (_, id) => inputs[Number(id)] },
    workDir: path.join(output, `work-${seconds}`), outputPath: file, edition: 'radio', format: 'flac',
    radio: { targetLufs: -16, truePeak: -1.5, steps: [{ type: 'highpass', frequency: 30 }] }, signal, runFFmpeg, progress() {} });
  const pcm = path.join(output, `decoded-${seconds}.f32`);
  await runFFmpeg(['-n', '-i', file, '-map', '0:a:0', '-c:a', 'pcm_f32le', '-f', 'f32le', pcm], signal);
  const frames = (await stat(pcm)).size / 8;
  assert.equal(frames, seconds * 48000);
  assert.deepEqual(await Promise.all(inputs.map(audioChecksum)), sourceHashes);
  assert.equal(report.radio.validation, 'TECHNICAL_PASS');
  const logs = {};
  for (const [name, filter] of Object.entries({
    loudnorm: 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json',
    ebur128: 'ebur128=peak=true:framelog=verbose',
    ebur128Blocks: 'ebur128=peak=true:framelog=info',
    ebur128Upsampled: 'aresample=192000,ebur128=peak=true:framelog=verbose',
    loudnormUnity: `loudnorm=I=-16:TP=-1.5:LRA=11:linear=true:measured_I=-16:measured_TP=${report.qc.truePeakDb}:measured_LRA=${report.radio.filterDiagnostic.after.lra}:measured_thresh=-26:offset=0:print_format=json`
  })) {
    const args = ['-hide_banner', '-nostats', '-f', 'f32le', '-ar', '48000', '-ac', '2',
      '-i', pcm, '-af', filter, '-f', 'null', '-'];
    const stderr = await new Promise((resolve, reject) => {
      execFile(ffmpeg, args, { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve(stderr);
      });
    });
    logs[name] = `${name}-${seconds}.txt`;
    await writeFile(path.join(output, logs[name]), stderr);
  }
  evidence.push({ seconds, frames, file: path.basename(file), sha256: await audioChecksum(file),
    pcmSha256: await audioChecksum(pcm), channels: 2, sampleRate: 48000,
    policy: 'Native stereo, both channels included, no mono correction or trim, identical decoded full-file PCM',
    radio: report.radio, sourceHashes, logs });
}
const version = execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }).split(/\r?\n/)[0];
await writeFile(path.join(output, 'evidence.json'), JSON.stringify({ version, evidence }, null, 2));
