import { readFile } from 'node:fs/promises';

const RATE = 44100;
const PITCH_RATE = 8000;
const FFT_SIZE = 8192;
const WINDOW_SECONDS = .5;

function fft(real, imaginary) {
  const size = real.length;
  for (let index = 1, reversed = 0; index < size; index++) {
    let bit = size >> 1; while (reversed & bit) { reversed ^= bit; bit >>= 1; } reversed ^= bit;
    if (index < reversed) { [real[index], real[reversed]] = [real[reversed], real[index]]; [imaginary[index], imaginary[reversed]] = [imaginary[reversed], imaginary[index]]; }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const angle = -2 * Math.PI / length;
    for (let start = 0; start < size; start += length) {
      for (let index = 0; index < length / 2; index++) {
        const cosine = Math.cos(angle * index); const sine = Math.sin(angle * index); const other = start + index + length / 2; const current = start + index;
        const nextReal = real[other] * cosine - imaginary[other] * sine; const nextImaginary = real[other] * sine + imaginary[other] * cosine;
        real[other] = real[current] - nextReal; imaginary[other] = imaginary[current] - nextImaginary;
        real[current] += nextReal; imaginary[current] += nextImaginary;
      }
    }
  }
}
const bandPower = (power, rate, low, high) => { const first = Math.max(1, Math.floor(low / (rate / FFT_SIZE))); const last = Math.min(power.length - 1, Math.ceil(high / (rate / FFT_SIZE))); let sum = 0; for (let index = first; index <= last; index++) sum += power[index]; return sum; };
const db = value => value > 1e-12 ? 10 * Math.log10(value) : -120;
function flatness(power, rate, low, high) {
  const first = Math.max(1, Math.floor(low / (rate / FFT_SIZE))); const last = Math.min(power.length - 1, Math.ceil(high / (rate / FFT_SIZE)));
  const values = []; for (let index = first; index <= last; index++) if (power[index] > 1e-12) values.push(power[index]);
  if (values.length < 4) return null;
  const arithmetic = values.reduce((sum, value) => sum + value, 0) / values.length;
  const geometric = Math.exp(values.reduce((sum, value) => sum + Math.log(value), 0) / values.length);
  return geometric / Math.max(1e-20, arithmetic);
}
const median = values => { if (!values.length) return null; const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
const round = value => Math.round(value * 10) / 10;

function pitchTrack(mono, sampleRate) {
  const ratio = sampleRate / PITCH_RATE; const down = new Float32Array(Math.floor(mono.length / ratio));
  for (let index = 0; index < down.length; index++) {
    const start = Math.floor(index * ratio); const end = Math.max(start + 1, Math.floor((index + 1) * ratio)); let sum = 0;
    for (let cursor = start; cursor < end; cursor++) sum += mono[cursor] || 0;
    down[index] = sum / (end - start);
  }
  const frame = 320; const hop = 160; const minLag = Math.floor(PITCH_RATE / 500); const maxLag = Math.ceil(PITCH_RATE / 70);
  const track = [];
  for (let offset = 0; offset + frame + maxLag < down.length; offset += hop) {
    let energy = 0; for (let index = 0; index < frame; index++) energy += down[offset + index] ** 2;
    const rms = Math.sqrt(energy / frame); if (rms < .001) continue;
    let bestLag = 0; let best = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0; let a = 0; let b = 0;
      for (let index = 0; index < frame; index++) { const left = down[offset + index]; const right = down[offset + index + lag]; sum += left * right; a += left * left; b += right * right; }
      const value = a > 1e-12 && b > 1e-12 ? sum / Math.sqrt(a * b) : 0;
      if (value > best) { best = value; bestLag = lag; }
    }
    if (bestLag && best > .3) track.push({ t: offset / PITCH_RATE, pitch: PITCH_RATE / bestLag, confidence: best });
  }
  const jitters = [];
  for (let index = 1; index < track.length; index++) if (track[index].t - track[index - 1].t < .1) jitters.push(Math.abs(track[index].pitch - track[index - 1].pitch) / Math.max(1, track[index - 1].pitch));
  const bins = new Map();
  for (let index = 1; index < track.length; index++) {
    if (track[index].t - track[index - 1].t >= .1) continue;
    const bin = Math.floor(track[index].t); if (!bins.has(bin)) bins.set(bin, []); bins.get(bin).push(Math.abs(track[index].pitch - track[index - 1].pitch) / Math.max(1, track[index - 1].pitch));
  }
  return { track, jitter: median(jitters), bins: [...bins].map(([second, values]) => ({ second, jitter: median(values) })).filter(item => item.jitter !== null) };
}

export async function analyzeVocal({ inputPath, signal }) {
  const bytes = await readFile(inputPath); if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
  const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const mono = new Float32Array(Math.floor(samples.length / 2));
  for (let index = 0; index < mono.length; index++) mono[index] = (samples[index * 2] + samples[index * 2 + 1]) / 2;
  const windowSamples = Math.floor(RATE * WINDOW_SECONDS); const windows = [];
  const hann = new Float32Array(FFT_SIZE); for (let index = 0; index < FFT_SIZE; index++) hann[index] = .5 - .5 * Math.cos(2 * Math.PI * index / (FFT_SIZE - 1));
  for (let offset = 0; offset + FFT_SIZE <= mono.length; offset += windowSamples) {
    signal?.throwIfAborted();
    const real = new Float64Array(FFT_SIZE); const imaginary = new Float64Array(FFT_SIZE);
    for (let index = 0; index < FFT_SIZE; index++) real[index] = mono[offset + index] * hann[index];
    fft(real, imaginary);
    const power = new Float64Array(FFT_SIZE / 2); for (let index = 0; index < power.length; index++) power[index] = real[index] ** 2 + imaginary[index] ** 2;
    const sibilance = db(bandPower(power, RATE, 5000, 9000)) - db(bandPower(power, RATE, 1000, 4000));
    windows.push({ t: offset / RATE, end: Math.min(mono.length / RATE, (offset + windowSamples) / RATE), sibilance, flatness: flatness(power, RATE, 2000, 12000) });
  }
  const pitch = pitchTrack(mono, RATE);
  const flags = [];
  const add = (type, severity, start, end, message) => {
    const existing = flags.find(flag => flag.type === type && start <= flag.end + .51);
    if (existing) { existing.end = Math.max(existing.end, end); return; }
    flags.push({ type, severity, start: +start.toFixed(1), end: +end.toFixed(1), message });
  };
  for (const window of windows) {
    if (Number.isFinite(window.sibilance) && window.sibilance > 7) add('sibilance', window.sibilance > 12 ? 'warn' : 'info', window.t, window.end, `Năng lượng 5–9 kHz cao hơn 1–4 kHz ${window.sibilance.toFixed(1)} dB; nghe kỹ phụ âm gió.`);
    if (window.flatness !== null && window.flatness > .5) add('breathNoise', 'info', window.t, window.end, 'Phổ 2–12 kHz khá phẳng trong cửa sổ này; có thể là hơi thở/nhiễu nền hoặc hiệu ứng cố ý.');
  }
  for (const bin of pitch.bins) if (bin.jitter > .06) add('pitchInstability', 'info', Math.max(0, bin.second - .5), bin.second + 1.5, `Cao độ thay đổi tương đối lớn trong giây này (jitter ${(bin.jitter * 100).toFixed(1)}%).`);
  const sibilanceValues = windows.map(item => item.sibilance).filter(Number.isFinite);
  const breathCount = windows.filter(item => item.flatness !== null && item.flatness > .5).length;
  return {
    duration: mono.length / RATE,
    metrics: { sibilanceMedianDb: sibilanceValues.length ? +round(median(sibilanceValues)) : null, sibilanceMaxDb: sibilanceValues.length ? +round(Math.max(...sibilanceValues)) : null, pitchMedianHz: pitch.track.length ? +round(median(pitch.track.map(item => item.pitch))) : null, pitchJitter: pitch.jitter !== null ? +round(pitch.jitter * 100) / 100 : null, voicedFrames: pitch.track.length, breathWindows: breathCount },
    flags
  };
}
