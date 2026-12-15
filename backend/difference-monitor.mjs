import path from 'node:path';
import { open, stat } from 'node:fs/promises';
import { audioInputArgs, audioOutputArgs } from './audio-format.mjs';
import { fft } from './audio-analysis.mjs';

const db = value => 20 * Math.log10(Math.max(value, 1e-15));

export async function renderDifference({ source, processed, sampleRate, channels, workDir, outputPath, signal, runFFmpeg }) {
  const inputs = [source, processed];
  if (![1, 2].includes(channels)) throw new Error('Difference monitor supports mono or stereo.');
  const raw = inputs.map((_, index) => path.join(workDir, `delta-input-${index}.raw`));
  for (const [index, input] of inputs.entries()) {
    await runFFmpeg(['-n', ...audioInputArgs(input), '-map', '0:a:0', '-f', 'f32le', raw[index]], signal);
  }
  const [first, second] = await Promise.all(raw.map(file => stat(file)));
  if (first.size !== second.size || !first.size || first.size % (channels * 4)) throw new Error('PCM frame count differs.');
  const input = await open(raw[0], 'r');
  const comparison = await open(raw[1], 'r');
  const difference = path.join(workDir, 'delta.raw');
  const output = await open(difference, 'wx');
  const blocks = [Buffer.alloc(65536), Buffer.alloc(65536)];
  const real = new Float64Array(4096), imaginary = new Float64Array(4096);
  const taper = Float64Array.from(real, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / 4095));
  const lagError = new Float64Array(17);
  const edges = [0, ...[200, 750, 1000, 2000, 5000, 10000].filter(hz => hz < sampleRate / 2), sampleRate / 2];
  const bands = new Float64Array(edges.length - 1);
  const binBands = Uint8Array.from({ length: real.length / 2 + 1 }, (_, i) => {
    const upper = edges.findIndex(edge => edge > i * sampleRate / real.length);
    return upper < 0 ? bands.length - 1 : upper - 1;
  });
  let sum = 0, sourceSum = 0, peak = 0;
  try {
    for (let offset = 0; offset < first.size; offset += blocks[0].length) {
      signal?.throwIfAborted();
      const length = Math.min(blocks[0].length, first.size - offset);
      const reads = await Promise.all([input, comparison].map((file, index) => file.read(blocks[index], 0, length, offset)));
      if (reads.some(result => result.bytesRead !== length)) throw new Error('Incomplete PCM read.');
      for (let frame = 8; frame < length / (channels * 4) - 8; frame += 13) {
        for (let lag = -8; lag <= 8; lag++) {
          const change = blocks[0].readFloatLE(frame * channels * 4) - blocks[1].readFloatLE((frame + lag) * channels * 4);
          lagError[lag + 8] += change * change;
        }
      }
      for (let pos = 0; pos < length; pos += 4) {
        const original = blocks[0].readFloatLE(pos);
        const delta = original - blocks[1].readFloatLE(pos);
        sourceSum += original * original;
        sum += delta * delta;
        peak = Math.max(peak, Math.abs(delta));
        blocks[0].writeFloatLE(delta, pos);
      }
      for (let pos = 0; pos + real.length * channels * 4 <= length; pos += real.length * channels * 4) {
        for (let channel = 0; channel < channels; channel++) {
          for (let i = 0; i < real.length; i++) real[i] = blocks[0].readFloatLE(pos + (i * channels + channel) * 4) * taper[i];
          imaginary.fill(0);
          fft(real, imaginary);
          for (let i = 0; i <= real.length / 2; i++) {
            bands[binBands[i]] += (i === 0 || i === real.length / 2 ? 1 : 2) * (real[i] ** 2 + imaginary[i] ** 2);
          }
        }
      }
      await output.writeFile(blocks[0].subarray(0, length));
    }
  } finally { await Promise.all([input, comparison, output].map(file => file.close())); }
  const best = lagError.indexOf(Math.min(...lagError));
  const ambiguous = lagError.filter(error => error === lagError[best]).length > 1;
  if (!ambiguous && best !== 8) throw new Error('PCM sample alignment differs.');
  await runFFmpeg(['-n', '-f', 'f32le', '-ar', String(sampleRate), '-ac', String(channels), '-i', difference,
    ...audioOutputArgs('wavFloat32'), outputPath], signal);
  const total = bands.reduce((acc, value) => acc + value, 0);
  return { frames: first.size / (channels * 4), sampleRate, channels,
    alignment: { lagSamples: ambiguous ? null : 0, testedRange: [-8, 8], method: 'Minimum time-domain error, first channel, decimated probe' },
    rmsDbfs: db(Math.sqrt(sum / (first.size / 4))), peakDbfs: db(peak),
    relativeEnergyDb: sourceSum ? 10 * Math.log10(Math.max(sum / sourceSum, 1e-30)) : null,
    spectrum: { method: '4096-sample Hann FFT, complete windows, summed channel power',
      edgesHz: edges, fractions: Array.from(bands, value => total ? value / total : 0) },
    interpretation: 'Source minus version. May contain musical components and phase differences.' };
}
