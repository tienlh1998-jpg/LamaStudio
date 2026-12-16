import { spawn } from 'node:child_process';
import { once } from 'node:events';
import ffmpeg from './ffmpeg-runtime.mjs';
import { audioInputArgs } from './audio-format.mjs';

export async function measureNativePcm(input, { channels, bits, sampleRate, fft, rangeArgs, signal }) {
  if (!Number.isInteger(channels) || channels < 1 || channels > 32) return null;
  const decoder = spawn(ffmpeg, ['-nostdin', '-v', 'error', ...rangeArgs, ...audioInputArgs(input), '-map', '0:a:0',
    '-f', 'f32le', '-'], { signal, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const completion = once(decoder, 'close');
  completion.catch(() => {});
  const sums = new Float64Array(channels);
  const squares = new Float64Array(channels);
  const clips = new Float64Array(channels);
  const stride = channels * 4;
  const rail = bits ? 1 - 2 ** (1 - bits) : 1;
  const real = new Float64Array(2048), imaginary = new Float64Array(2048);
  const window = Float64Array.from(real, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (real.length - 1)));
  const edgesHz = [0, 80, 250, 500, 2000, 5000, 10000, 20000].filter(edge => edge < sampleRate / 2);
  edgesHz.push(sampleRate / 2);
  const power = new Float64Array(edgesHz.length - 1);
  const binBand = Uint8Array.from({ length: real.length / 2 + 1 }, (_, i) => {
    const band = edgesHz.findIndex(edge => edge > i * sampleRate / real.length);
    return band < 0 ? power.length - 1 : band - 1;
  });
  const spectral = Array.from({ length: channels }, () => new Float64Array(real.length));
  const upperBand = edgesHz.findIndex((edge, index) => edge === 5000 && edgesHz[index + 1] === 10000);
  const upperBandRegions = [];
  const secondsPerWindow = real.length / sampleRate;
  let activeUpper;
  const closeUpper = () => {
    if (activeUpper?.count >= 3 && activeUpper.count * secondsPerWindow <= 1.5) {
      upperBandRegions.push({ start: activeUpper.start * secondsPerWindow,
        end: (activeUpper.start + activeUpper.count) * secondsPerWindow,
        peakShare: activeUpper.peakShare });
      upperBandRegions.sort((a, b) => b.peakShare - a.peakShare);
      upperBandRegions.splice(6);
    }
    activeUpper = null;
  };
  let spectralOffset = 0, spectralWindows = 0;
  const addSpectrum = () => {
    spectralWindows++;
    let windowPower = 0, upperPower = 0;
    for (const channel of spectral) {
      for (let i = 0; i < real.length; i++) real[i] = channel[i] * window[i];
      imaginary.fill(0);
      fft(real, imaginary);
      for (let i = 0; i < binBand.length; i++) {
        const energy = (real[i] ** 2 + imaginary[i] ** 2) * (i === 0 || i === real.length / 2 ? 1 : 2);
        power[binBand[i]] += energy;
        windowPower += energy;
        if (binBand[i] === upperBand) upperPower += energy;
      }
    }
    const meanSquare = windowPower / (channels * real.length ** 2 * .375);
    const share = windowPower ? upperPower / windowPower : 0;
    if (share >= .55 && meanSquare >= .0001) {
      activeUpper ??= { start: spectralWindows - 1, count: 0, peakShare: 0 };
      activeUpper.count++;
      activeUpper.peakShare = Math.max(share, activeUpper.peakShare);
    } else if (activeUpper) closeUpper();
    spectralOffset = 0;
  };
  let tail = Buffer.alloc(0), frames = 0, cross = 0;
  try {
    for await (const chunk of decoder.stdout) {
      signal?.throwIfAborted();
      const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk;
      const end = bytes.length - bytes.length % stride;
      for (let offset = 0; offset < end; offset += stride) {
        for (let channel = 0; channel < channels; channel++) {
          const value = bytes.readFloatLE(offset + channel * 4);
          sums[channel] += value;
          spectral[channel][spectralOffset] = value;
          squares[channel] += value * value;
          if (Math.abs(value) >= rail) clips[channel]++;
          if (channel === 1 && channels === 2) cross += value * bytes.readFloatLE(offset);
        }
        if (++spectralOffset === real.length) addSpectrum();
      }
      frames += end / stride;
      tail = bytes.subarray(end);
    }
    if ((await completion)[0] !== 0 || !frames || tail.length) throw new Error('PCM analysis did not finish cleanly.');
    signal?.throwIfAborted();
  } finally {
    if (decoder.exitCode === null && decoder.signalCode === null) decoder.kill();
  }
  if (spectralOffset) {
    for (const channel of spectral) channel.fill(0, spectralOffset);
    addSpectrum();
  }
  if (activeUpper) closeUpper();
  const totalPower = power.reduce((sum, value) => sum + value, 0);
  const centered = Array.from(squares, (square, i) => Math.max(0, square - sums[i] ** 2 / frames));
  return {
    frames,
    clipSamplesPerChannel: Array.from(clips),
    clippingPercent: 100 * clips.reduce((total, value) => total + value, 0) / (frames * channels),
    dcOffsetPerChannel: Array.from(sums, sum => sum / frames),
    stereoCorrelation: channels === 2 && centered[0] && centered[1]
      ? Math.max(-1, Math.min(1, (cross - sums[0] * sums[1] / frames) / Math.sqrt(centered[0] * centered[1]))) : null,
    stereoBalanceDb: channels === 2 && squares[0] && squares[1] ? 10 * Math.log10(squares[0] / squares[1]) : null,
    monoFoldDownRelativeDb: channels === 2 && squares[0] + squares[1] > 0
      ? 10 * Math.log10(Math.max(1e-30, (squares[0] + squares[1] + 2 * cross) / (2 * (squares[0] + squares[1])))) : null,
    spectrum: { edgesHz, fractions: totalPower ? Array.from(power, value => value / totalPower) : null,
      windows: spectralWindows, upperBandRegions,
      method: 'Native PCM, 2048-sample Hann FFT, summed channel power, final padded window' },
    rail
  };
}
