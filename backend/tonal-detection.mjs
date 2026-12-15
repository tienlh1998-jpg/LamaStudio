import { spawn } from 'node:child_process';
import { once } from 'node:events';
import ffmpeg from './ffmpeg-runtime.mjs';
import { audioInputArgs } from './audio-format.mjs';
import { fft } from './audio-analysis.mjs';

const rate = 4096;
const size = 8192;
const taper = Float64Array.from({ length: size }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (size - 1)));
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const db = value => 20 * Math.log10(Math.max(value, 1e-15));

export async function detectPersistentTones(inputPath, signal) {
  const child = spawn(ffmpeg, ['-nostdin', '-v', 'error', ...audioInputArgs(inputPath), '-map', '0:a:0',
    '-ar', String(rate), '-ac', '2', '-f', 'f32le', '-'], { signal, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const exit = once(child, 'close');
  exit.catch(() => {});
  const tracks = new Map();
  const real = [new Float64Array(size), new Float64Array(size)];
  const imag = new Float64Array(size);
  const amplitudes = new Float64Array(size / 2);
  let pending = Buffer.alloc(0);
  let windows = 0;
  try {
    for await (const chunk of child.stdout) {
      signal?.throwIfAborted();
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= size * 8) {
        for (let channel = 0; channel < 2; channel++) {
          for (let i = 0; i < size; i++) real[channel][i] = pending.readFloatLE(i * 8 + channel * 4) * taper[i];
          imag.fill(0);
          fft(real[channel], imag);
          for (let i = 0; i < amplitudes.length; i++) real[channel][i] = Math.hypot(real[channel][i], imag[i]) * 4 / size;
        }
        for (let i = 0; i < amplitudes.length; i++) amplitudes[i] = Math.hypot(real[0][i], real[1][i]) / Math.SQRT2;
        for (let i = 40; i < 3800; i++) {
          const center = amplitudes[i];
          if (center < .000316 || center <= amplitudes[i - 1] || center <= amplitudes[i + 1]) continue;
          const adjacent = [];
          for (let j = 5; j <= 30; j++) adjacent.push(amplitudes[i - j], amplitudes[i + j]);
          const prominence = db(center) - db(median(adjacent));
          if (prominence < 10) continue;
          const l = db(amplitudes[i - 1]), m = db(center), r = db(amplitudes[i + 1]);
          const frequency = (i + .5 * (l - r) / (l - 2 * m + r)) / 2;
          const slot = tracks.get(i) ?? { count: 0, mean: 0, m2: 0, prominence: 0, balance: 0, regions: [] };
          slot.count++;
          const error = frequency - slot.mean;
          slot.mean += error / slot.count;
          slot.m2 += error * (frequency - slot.mean);
          slot.prominence += prominence;
          slot.balance += db(real[0][i]) - db(real[1][i]);
          const last = slot.regions.at(-1);
          if (last?.end === windows * 2) last.end += 2;
          else if (slot.regions.length < 32) slot.regions.push({ start: windows * 2, end: windows * 2 + 2 });
          else slot.regionsTruncated = true;
          tracks.set(i, slot);
        }
        windows++;
        pending = pending.subarray(size * 8);
      }
    }
    if ((await exit)[0] !== 0) throw new Error('Could not decode audio for tonal analysis.');
    signal?.throwIfAborted();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  return {
    classification: 'MEASURED', method: 'Hann FFT v1, 2 s non-overlapping, 0.5 Hz bins, log-parabolic interpolation',
    analysisRate: rate, frequencyRange: [20, 1900], windows, coveredSeconds: windows * 2,
    omittedTailSeconds: pending.length / (rate * 8), channelPolicy: 'analysis stereo downmix or mono duplication',
    thresholds: { prominenceDb: 10, minimumAmplitudeDbfs: -70, minimumPersistence: .6 },
    components: [...tracks.values()].filter(t => t.count >= Math.max(3, windows * .6))
      .sort((a, b) => b.count - a.count || b.prominence / b.count - a.prominence / a.count).slice(0, 16)
      .map(t => ({ frequency: t.mean, persistence: t.count / windows, stabilityStdHz: Math.sqrt(t.m2 / t.count),
        prominenceDb: t.prominence / t.count, leftMinusRightDb: t.balance / t.count, regions: t.regions,
        regionsTruncated: Boolean(t.regionsTruncated), confidence: 'HEURISTIC', origin: 'UNKNOWN' }))
  };
}
