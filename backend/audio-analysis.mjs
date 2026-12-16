import { measureNativePcm } from './pcm-analysis.mjs';
import { audioInputArgs } from './audio-format.mjs';
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import ffmpeg from './ffmpeg-runtime.mjs';

const RATE = 48000;
const SEGMENT_SECONDS = 12;
const FFT_SIZE = 8192;
const HOP = 4096;
const SPECTROGRAM_SECONDS = 60;
const BIN_HZ = RATE / FFT_SIZE;

function runFFmpegCapture(args, signal, onTime, onDiagnostic) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], { windowsHide: true, signal });
    let stdout = ''; let stderr = ''; let head = ''; let total = 0;
    let pending = ''; let processError;
    child.stdout.on('data', chunk => {
      stdout += chunk; const lines = stdout.split(/\r?\n/); stdout = lines.pop() || '';
      for (const line of lines) { const match = /^out_time_us=(\d+)/.exec(line); if (match && onTime) onTime(Number(match[1]) / 1e6); }
    });
    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      if (onDiagnostic) {
        const lines = (pending + text).split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) onDiagnostic(line);
      }
      total += text.length;
      if (head.length < 30000) head += text.slice(0, 30000 - head.length);
      stderr = (stderr + text).slice(-1000000);
    });
    child.on('error', error => { processError = error; });
    child.on('close', code => {
      if (pending) onDiagnostic?.(pending);
      if (processError) { reject(processError); return; }
      if (code !== 0 || signal?.aborted) {
        reject(new Error(signal?.aborted ? 'Đã hủy tác vụ.' : (stderr.slice(-1500) || `FFmpeg dừng (${code}).`)));
        return;
      }
      resolve(total <= stderr.length ? stderr : `${head.slice(0, Math.min(head.length, total - stderr.length))}\n${stderr}`);
    });
  });
}

const number = (pattern, text, fallback = null) => {
  const matches = [...text.matchAll(pattern)]; const value = matches.length ? Number(matches.at(-1)[1]) : NaN;
  return Number.isFinite(value) ? value : fallback;
};

function parseInfo(stderr) {
  const durationMatch = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(stderr);
  const duration = durationMatch ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]) : null;
  const audioLine = /Audio:\s*([^\n]+)/.exec(stderr)?.[1] || '';
  const sampleRate = Number(/,\s*(\d+)\s*Hz/.exec(audioLine)?.[1]) || null;
  const channelMatch = /,\s*(mono|stereo|(\d+)\s+channels|5\.1|7\.1)\b/.exec(audioLine);
  const channelsText = channelMatch?.[1] || '';
  const channels = channelMatch?.[2] ? Number(channelMatch[2]) : channelsText === 'mono' ? 1 : channelsText === 'stereo' ? 2 : channelsText === '5.1' ? 6 : channelsText === '7.1' ? 8 : null;
  const bitDepth = Number(/pcm_[su](\d+)(?:le|be)/.exec(audioLine)?.[1]) || null;
  return { duration, sampleRate, channels, channelsText, bitDepth, audioLine };
}

function parseOverall(stderr) {
  const index = stderr.lastIndexOf('Overall');
  const section = index >= 0 ? stderr.slice(index) : stderr;
  const peak = number(/Peak level dB:\s*(-?[\d.]+|-inf)/g, section);
  const rms = number(/RMS level dB:\s*(-?[\d.]+|-inf)/g, section);
  const dc = number(/DC offset:\s*(-?[\d.]+)/g, section);
  const max = number(/Max level:\s*(-?[\d.]+)/g, section);
  return { peakDb: peak, rmsDb: rms, dcOffset: dc === null ? null : Math.abs(dc), maxLevel: max };
}

function parseLoudness(stderr) {
  return {
    lufs: number(/I:\s*(-?[\d.]+|-inf) LUFS/g, stderr),
    lra: number(/LRA:\s*(-?[\d.]+) LU/g, stderr),
    truePeakDb: number(/Peak:\s*(-?[\d.]+|-inf) dBFS/g, stderr)
  };
}

function silenceAccumulator() {
  let start = null;
  let total = 0;
  let longest = 0;
  return {
    read(line) {
      const opening = /silence_start:\s*(-?[\d.]+)/.exec(line);
      const closing = /silence_duration:\s*([\d.]+)/.exec(line);
      if (opening) start = Number(opening[1]);
      if (closing) {
        const value = Number(closing[1]);
        total += value;
        longest = Math.max(longest, value);
        start = null;
      }
    },
    summarize(duration) {
      const tail = start === null ? 0 : Math.max(0, duration - start);
      return { total: +(total + tail).toFixed(2), longest: +Math.max(longest, tail).toFixed(2) };
    }
  };
}

export function fft(real, imaginary) {
  const size = real.length;
  for (let index = 1, reversed = 0; index < size; index++) {
    let bit = size >> 1;
    while (reversed & bit) { reversed ^= bit; bit >>= 1; }
    reversed ^= bit;
    if (index < reversed) { [real[index], real[reversed]] = [real[reversed], real[index]]; [imaginary[index], imaginary[reversed]] = [imaginary[reversed], imaginary[index]]; }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const angle = -2 * Math.PI / length;
    for (let start = 0; start < size; start += length) {
      for (let index = 0; index < length / 2; index++) {
        const cosine = Math.cos(angle * index); const sine = Math.sin(angle * index);
        const other = start + index + length / 2; const current = start + index;
        const nextReal = real[other] * cosine - imaginary[other] * sine;
        const nextImaginary = real[other] * sine + imaginary[other] * cosine;
        real[other] = real[current] - nextReal; imaginary[other] = imaginary[current] - nextImaginary;
        real[current] += nextReal; imaginary[current] += nextImaginary;
      }
    }
  }
}

function spectrumOf(samples, signal) {
  const window = new Float32Array(FFT_SIZE);
  for (let index = 0; index < FFT_SIZE; index++) window[index] = .5 - .5 * Math.cos(2 * Math.PI * index / (FFT_SIZE - 1));
  const bins = FFT_SIZE / 2; const power = new Float64Array(bins); let frames = 0;
  for (let offset = 0; offset + FFT_SIZE <= samples.length; offset += HOP) {
    if ((frames & 31) === 0) signal?.throwIfAborted();
    const real = new Float64Array(FFT_SIZE); const imaginary = new Float64Array(FFT_SIZE);
    for (let index = 0; index < FFT_SIZE; index++) real[index] = samples[offset + index] * window[index];
    fft(real, imaginary);
    for (let index = 0; index < bins; index++) power[index] += real[index] ** 2 + imaginary[index] ** 2;
    frames++;
  }
  if (!frames) return null;
  for (let index = 0; index < bins; index++) power[index] /= frames;
  return power;
}

function bandPower(power, low, high) {
  const first = Math.max(1, Math.floor(low / BIN_HZ)); const last = Math.min(power.length - 1, Math.ceil(high / BIN_HZ));
  let sum = 0; for (let index = first; index <= last; index++) sum += power[index]; return sum;
}
function db(value) { return value > 1e-20 ? 10 * Math.log10(value) : -100; }
function flatnessRange(power, low, high) {
  let logSum = 0; let sum = 0; let count = 0;
  const first = Math.max(1, Math.floor(low / BIN_HZ)); const last = Math.min(power.length - 1, Math.ceil(high / BIN_HZ));
  for (let index = first; index <= last; index++) { const value = power[index] + 1e-20; logSum += Math.log(value); sum += value; count++; }
  return count ? Math.max(0, Math.min(1, Math.exp(logSum / count) / (sum / count))) : 0;
}
function flatness(power) { return flatnessRange(power, 50, 20000); }
function hfFlatness(power) { return flatnessRange(power, 10000, 20000); }
function spectrumDb(power) { const result = new Float64Array(power.length); for (let index = 0; index < power.length; index++) result[index] = db(power[index]); return result; }

function detectHfCutoff(power) {
  let max = -Infinity; const bands = [];
  for (let center = 63; center <= 20000 * 2 ** (1 / 6); center *= 2 ** (1 / 3)) {
    const width = center * (2 ** (1 / 6) - 2 ** (-1 / 6));
    const value = db(bandPower(power, Math.max(30, center - width / 2), Math.min(20000, center + width / 2)));
    bands.push({ center, value }); if (value > max) max = value;
  }
  const audible = bands.filter(item => item.value > max - 45 && item.value > -100);
  return audible.length ? Math.round(audible.at(-1).center) : null;
}

function detectHum(power) {
  const spectrum = spectrumDb(power);
  let best = null;
  for (const frequency of [50, 60]) {
    const peak = spectrum[Math.round(frequency / BIN_HZ)];
    const neighbors = [];
    for (let bin = Math.max(1, Math.round((frequency - 10) / BIN_HZ)); bin <= Math.round((frequency + 10) / BIN_HZ); bin++) {
      if (Math.abs(bin * BIN_HZ - frequency) > 2.5) neighbors.push(spectrum[bin]);
    }
    neighbors.sort((a, b) => a - b);
    const baseline = neighbors[Math.floor(neighbors.length / 2)];
    const prominence = peak - baseline;
    if (Number.isFinite(prominence) && (!best || prominence > best.prominence)) best = { frequency, prominence };
  }
  return best && best.prominence > 8 ? best : null;
}

function timeStatistics(samples, signal) {
  const frame = Math.max(1, Math.round(RATE * .05)); const levels = []; let rmsTotal = 0; let count = 0;
  let clipping = 0; let diffClicks = 0; let lastClick = -Infinity;
  for (let offset = 0; offset < samples.length; offset += frame) {
    if ((offset / frame) % 64 === 0) signal?.throwIfAborted();
    let sum = 0; let peak = 0;
    for (let index = offset; index < Math.min(samples.length, offset + frame); index++) { const value = samples[index]; sum += value * value; peak = Math.max(peak, Math.abs(value)); if (Math.abs(value) >= .999) clipping++; }
    const length = Math.min(samples.length, offset + frame) - offset;
    const rms = Math.sqrt(sum / Math.max(1, length)); levels.push(db(rms)); rmsTotal += sum; count += length;
    if (offset > 0 && offset - lastClick > RATE * .002) {
      // A jump relative to the local level; percussion can also trigger this, so it is only a warning signal.
      const jump = Math.abs(samples[offset] - samples[offset - 1]);
      if (jump > .2 && jump > Math.max(.05, rms) * 6) { diffClicks++; lastClick = offset; }
    }
  }
  levels.sort((a, b) => a - b);
  const noiseFloorDb = levels.length ? levels[Math.max(0, Math.floor(levels.length * .1))] : null;
  const rmsDb = count ? db(rmsTotal / count) : null;
  const spread = noiseFloorDb !== null && rmsDb !== null ? rmsDb - noiseFloorDb : null;
  const estimatedNoiseFloor = spread !== null && spread >= 6 ? noiseFloorDb : null;
  return { noiseFloorDb: estimatedNoiseFloor, rmsDb, snrDb: estimatedNoiseFloor !== null ? spread : null, clipping, clicks: diffClicks };
}

function stereoStatistics(samples, signal) {
  let sumL = 0; let sumR = 0; let sumLR = 0; let sumLL = 0; let sumRR = 0; let count = 0;
  for (let index = 0; index + 1 < samples.length; index += 2) {
    if ((index & 262143) === 0) signal?.throwIfAborted();
    const left = samples[index]; const right = samples[index + 1];
    sumL += left; sumR += right; sumLR += left * right; sumLL += left * left; sumRR += right * right; count++;
  }
  if (!count) return null;
  const meanL = sumL / count; const meanR = sumR / count;
  const covariance = sumLR / count - meanL * meanR;
  const varianceL = sumLL / count - meanL * meanL; const varianceR = sumRR / count - meanR * meanR;
  const correlation = varianceL > 1e-12 && varianceR > 1e-12 ? covariance / Math.sqrt(varianceL * varianceR) : null;
  return { correlation, balanceDb: db(sumLL) - db(sumRR) };
}

function mergeSegments(segments) {
  const flat = segments.map(item => item.flat).filter(Number.isFinite);
  const hf = segments.map(item => item.hfFlatness).filter(Number.isFinite);
  const hfRatio = segments.map(item => item.hfRatio).filter(Number.isFinite);
  const noise = segments.map(item => item.noiseFloorDb).filter(Number.isFinite);
  const snr = segments.map(item => item.snrDb).filter(Number.isFinite);
  const lowFlat = segments.map(item => item.lowFlat).filter(Number.isFinite);
  const cutoff = segments.filter(item => item.lowFlat > .06).map(item => item.cutoff).filter(Number.isFinite);
  const stereo = segments.map(item => item.stereo).filter(Boolean);
  const median = values => { if (!values.length) return null; const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
  return {
    spectralFlatness: median(flat), lowFlatness: median(lowFlat), hfFlatness: median(hf), hfRatio: median(hfRatio),
    noiseFloorDb: median(noise), snrDb: median(snr), hfCutoffHz: cutoff.length ? Math.min(...cutoff) : null,
    hum: segments.map(item => item.hum).filter(Boolean).sort((a, b) => b.prominence - a.prominence)[0] || null,
    clipping: segments.reduce((sum, item) => sum + item.clipping, 0),
    clicks: segments.reduce((sum, item) => sum + item.clicks, 0),
    analyzedSeconds: segments.reduce((sum, item) => sum + item.length, 0),
    stereo: stereo.length ? { correlation: median(stereo.map(item => item.correlation).filter(Number.isFinite)), balanceDb: median(stereo.map(item => item.balanceDb).filter(Number.isFinite)) } : null
  };
}

function buildReport({ info, sourceDuration = info.duration, overall, loudness, silence, merged, spectrogram }) {
  const duration = info.duration;
  const channels = info.channels;
  const sourceIsMono = channels === 1 || info.channelsText === 'mono';
  const clippingPercent = merged.clipping / Math.max(1, merged.analyzedSeconds * RATE) * 100;
  const clicksPerMinute = merged.analyzedSeconds ? merged.clicks / merged.analyzedSeconds * 60 : 0;
  const warnings = [];
  const add = (level, title, detail, action) => warnings.push({ level, title, detail, action });
  if (overall.peakDb !== null && overall.peakDb >= -.1) add('danger', 'Có dấu hiệu clipping', `Peak ${overall.peakDb.toFixed(1)} dBFS; ${clippingPercent.toFixed(3)}% mẫu chạm trần.`, 'Hạ gain/limiter và xuất lại từ nguồn; lọc nhiễu không sửa được clipping.');
  else if (loudness.truePeakDb !== null && loudness.truePeakDb > -1) add('warn', 'True peak cao', `True peak ${loudness.truePeakDb.toFixed(1)} dBFS.`, 'Hạ gain khoảng 1 dB để tránh méo khi phát trên loa/streaming.');
  if (loudness.lufs !== null && loudness.lufs > -9) add('warn', 'Độ lớn khá cao', `Integrated loudness ${loudness.lufs.toFixed(1)} LUFS.`, 'Kiểm tra limiter; giảm gain nếu nghe mệt hoặc thấy méo.');
  else if (loudness.lufs !== null && loudness.lufs < -22) add('info', 'Nhạc khá nhỏ', `Integrated loudness ${loudness.lufs.toFixed(1)} LUFS.`, 'Có thể tăng gain nhẹ nếu cần, tránh cắt đỉnh.');
  if (merged.hfCutoffHz !== null && merged.hfCutoffHz < 17000 && (merged.lowFlatness ?? 0) > .1) add('warn', 'Dải tần bị giới hạn', `Năng lượng âm thanh có thể dừng quanh ${(merged.hfCutoffHz / 1000).toFixed(1)} kHz.`, 'Thường do codec hoặc bản render AI; lọc nhiễu không phục hồi được dải tần đã mất. Hãy dùng bản gốc chất lượng cao hơn nếu có.');
  if (merged.spectralFlatness !== null && merged.spectralFlatness > .38 && (merged.noiseFloorDb ?? -100) > -62) add('warn', 'Nhiều thành phần nhiễu', `Spectral flatness ${merged.spectralFlatness.toFixed(2)}; noise floor ${merged.noiseFloorDb?.toFixed(1)} dB.`, 'Thử Lọc nhiễu ở mức 30–50%, nghe A/B; kiểm tra lại sau khi lọc.');
  if (merged.hfFlatness !== null && merged.hfFlatness > .45 && (merged.hfRatio ?? 0) > .04) add((merged.hfFlatness > .8 && (merged.hfRatio ?? 0) > .12) ? 'danger' : 'warn', 'Hiss / tạp âm tần cao', `Flatness 10–20 kHz ${merged.hfFlatness.toFixed(2)}.`, 'Thử Lọc nhiễu; nếu là hiệu ứng âm thanh cố ý, bỏ qua cảnh báo này.');
  if (merged.hum) add('warn', 'Có hum tần thấp', `Đỉnh quanh ${merged.hum.frequency} Hz, nổi ${merged.hum.prominence.toFixed(1)} dB so với nền.`, 'Dùng notch 50/60 Hz trong DAW; kiểm tra nguồn điện/thiết bị thu.');
  if (overall.dcOffset > .002) add('info', 'DC offset', `DC offset ${(overall.dcOffset * 100).toFixed(3)}%.`, 'High-pass khoảng 20 Hz để loại DC.');
  if (!sourceIsMono && merged.stereo && merged.stereo.correlation !== null && merged.stereo.correlation < -.2) add('danger', 'Hai kênh có dấu hiệu ngược pha', `Tương quan L/R ${merged.stereo.correlation.toFixed(2)}.`, 'Kiểm tra pha/nguồn; nghe thử khi chuyển sang mono.');
  else if (!sourceIsMono && merged.stereo && merged.stereo.correlation !== null && merged.stereo.correlation > .985) add('info', 'Gần như mono', `Tương quan L/R ${merged.stereo.correlation.toFixed(2)}.`, 'Nếu muốn không gian stereo rộng hơn, kiểm tra bản mix gốc.');
  if (silence.total >= Math.max(3, duration * .08) || silence.longest >= 3) add('info', 'Nhiều khoảng lặng', `Tổng ${silence.total.toFixed(1)} giây; khoảng dài nhất ${silence.longest.toFixed(1)} giây.`, 'Cắt khoảng lặng nếu không cần.');
  if (clicksPerMinute > 30) add('info', 'Nhiều transient mạnh', `~${clicksPerMinute.toFixed(0)} điểm/1 phút.`, 'Có thể là trống/percussion; nếu nghe như click/pop, kiểm tra file gốc hoặc dùng công cụ sửa click.');
  if (!warnings.length) add('good', 'Không thấy dấu hiệu bất thường rõ', 'Các chỉ số chính nằm trong ngưỡng tham khảo.', 'Vẫn nên nghe trên tai nghe/loa trước khi xuất.');
  const score = Math.max(0, Math.min(100, 100 - warnings.reduce((sum, item) => sum + (item.level === 'danger' ? 25 : item.level === 'warn' ? 12 : item.level === 'info' ? 3 : 0), 0)));
  const verdict = warnings.some(item => item.level === 'danger') ? 'Có vấn đề' : warnings.some(item => item.level === 'warn') ? 'Cần chú ý' : 'Tốt';
  return {
    duration, sourceDuration, sourceSampleRate: info.sampleRate, channels: info.channels, channelsText: info.channelsText,
    score, verdict, warnings, spectrogram,
    metrics: {
      peakDb: overall.peakDb, truePeakDb: loudness.truePeakDb, lufs: loudness.lufs, lra: loudness.lra,
      rmsDb: overall.rmsDb, crestDb: overall.peakDb !== null && overall.rmsDb !== null ? overall.peakDb - overall.rmsDb : null,
      dcOffset: overall.dcOffset, clippingPercent, clicksPerMinute,
      noiseFloorDb: merged.noiseFloorDb, snrDb: merged.snrDb, spectralFlatness: merged.spectralFlatness, lowFlatness: merged.lowFlatness, hfFlatness: merged.hfFlatness,
      hfRatio: merged.hfRatio, hfCutoffHz: merged.hfCutoffHz, hum: merged.hum,
      silenceTotal: silence.total, silenceLongest: silence.longest,
      stereoCorrelation: merged.stereo?.correlation ?? null, stereoBalanceDb: merged.stereo?.balanceDb ?? null,
      analyzedSeconds: merged.analyzedSeconds
    },
    disclaimer: 'Phân tích DSP tham khảo, không phải điểm MOS/quality đã huấn luyện. Nên nghe kiểm tra trên tai nghe hoặc loa trước khi quyết định xử lý.'
  };
}

export async function analyzeAudio({ inputPath, outputDir, region, signal, progress = () => {} }) {
  if (!ffmpeg) throw new Error('Không tìm thấy FFmpeg để phân tích.');
  if (region !== undefined && (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end)
    || region.start < 0 || region.end - region.start < .2 || region.end - region.start > 60)) {
    throw Object.assign(new Error('Vùng phân tích phải dài từ 0,2 đến 60 giây.'), { status: 400 });
  }
  await mkdir(outputDir, { recursive: true });
  progress(4, 'Đang đọc thông tin file âm thanh');
  progress(undefined, 'Đang phân tích toàn file…');
  const offset = region?.start ?? 0;
  const rangeArgs = region ? ['-ss', String(offset), '-t', String(region.end - offset)] : [];
  const statsArgs = [...rangeArgs, ...audioInputArgs(inputPath), '-vn', '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=info,astats=metadata=0:reset=0,silencedetect=noise=-50dB:d=1', '-f', 'null', '-'];
  const silence = silenceAccumulator();
  const shortTermBins = new Uint32Array(1401);
  let shortTermCount = 0;
  const stderr = await runFFmpegCapture(statsArgs, signal, undefined, line => {
    silence.read(line);
    const sample = /\bt:\s*([\d.]+).*?\bS:\s*(-?[\d.]+)\s+I:/.exec(line);
    if (!sample || Number(sample[1]) < 3 || Number(sample[2]) <= -69.9) return;
    const bin = Math.round((Number(sample[2]) + 100) * 10);
    if (bin >= 0 && bin < shortTermBins.length) { shortTermBins[bin]++; shortTermCount++; }
  });
  const sourceInfo = parseInfo(stderr);
  const sourceDuration = sourceInfo.duration;
  if (region && region.end > sourceDuration) throw Object.assign(new Error('Vùng phân tích vượt thời lượng nguồn.'), { status: 400 });
  const duration = region ? region.end - offset : sourceDuration;
  const info = { ...sourceInfo, duration };
  if (!duration || !Number.isFinite(duration) || duration <= 0) throw new Error('Không đọc được thời lượng file âm thanh.');
  progress(38, 'Đang lấy mẫu các đoạn âm thanh');
  const length = Math.min(SEGMENT_SECONDS, duration);
  const starts = duration <= length + .1 ? [0] : [...new Set([0, Math.max(0, (duration - length) / 2), Math.max(0, duration - length)].map(value => +value.toFixed(2)))];
  const segments = [];
  for (let index = 0; index < starts.length; index++) {
    signal?.throwIfAborted();
    const start = starts[index]; const pcmPath = path.join(outputDir, `segment-${index}.f32`);
    let bytes;
    try {
      await runFFmpegCapture(['-ss', String(offset + start), '-t', String(length), ...audioInputArgs(inputPath), '-vn', '-map', '0:a:0', '-ac', '2', '-ar', String(RATE), '-f', 'f32le', '-y', pcmPath], signal);
      bytes = await readFile(pcmPath);
    } finally {
      await rm(pcmPath, { force: true });
    }
    const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const mono = new Float32Array(samples.length / 2);
    for (let sample = 0; sample < mono.length; sample++) mono[sample] = (samples[sample * 2] + samples[sample * 2 + 1]) / 2;
    progress(42 + Math.round((index + 1) / starts.length * 12), `Đang lấy mẫu ${index + 1}/${starts.length}`);
    segments.push({ start, length, samples, mono });
  }
  progress(56, 'Đang tính phổ và các chỉ số nhiễu');
  const analyzed = [];
  for (let index = 0; index < segments.length; index++) {
    signal?.throwIfAborted();
    const segment = segments[index]; const power = spectrumOf(segment.mono, signal);
    if (power) {
      const stats = timeStatistics(segment.mono, signal);
      const hfRatio = bandPower(power, 14000, 20000) / Math.max(1e-20, bandPower(power, 50, 20000));
      const hasHigh = hfRatio > .001 && bandPower(power, 10000, 20000) > 1e-12;
      analyzed.push({ ...stats, length: segment.length, flat: flatness(power), lowFlat: flatnessRange(power, 50, 12000), hfFlatness: hasHigh ? hfFlatness(power) : null, hfRatio: hasHigh ? hfRatio : 0, cutoff: detectHfCutoff(power), hum: detectHum(power), stereo: stereoStatistics(segment.samples, signal) });
    }
    progress(56 + Math.round((index + 1) / segments.length * 20), `Đang phân tích đoạn ${index + 1}/${segments.length}`);
  }
  if (!analyzed.length) throw new Error('Không đủ dữ liệu để phân tích file này.');
  const merged = mergeSegments(analyzed);
  progress(80, 'Đang tạo spectrogram');
  const spectrogramPath = path.join(outputDir, 'spectrogram.png');
  let spectrogram = null;
  try {
    await runFFmpegCapture(['-ss', String(offset), '-t', String(Math.min(duration, SPECTROGRAM_SECONDS)), ...audioInputArgs(inputPath), '-filter_complex', '[0:a:0]aformat=sample_rates=48000:channel_layouts=stereo,showspectrumpic=s=1024x384:legend=1:scale=log[picture]', '-map', '[picture]', '-frames:v', '1', '-y', spectrogramPath], signal);
    const png = await readFile(spectrogramPath);
    spectrogram = `data:image/png;base64,${png.toString('base64')}`;
  } catch (error) { if (signal?.aborted) throw error; }
  finally { await rm(spectrogramPath, { force: true }).catch(() => {}); }
  progress(94, 'Đang tổng hợp báo cáo');
  const report = buildReport({ info, sourceDuration, overall: parseOverall(stderr), loudness: parseLoudness(stderr), silence: silence.summarize(duration), merged, spectrogram });
  const interval = { start: offset, end: offset + duration };
  const sampled = { method: 'FFT / PCM', ranges: segments.map(segment => ({
    start: offset + segment.start,
    end: Math.min(interval.end, offset + segment.start + segment.samples.length / (2 * RATE))
  })) };
  const measured = { ...interval, method: 'FFmpeg ebur128 / astats / silencedetect' };
  report.coverage = {
    algorithmVersion: 3,
    scope: region ? 'region' : 'full-file',
    ...(region ? { region: measured } : { fullFile: measured }),
    sampled,
    spectrogram: spectrogram ? { start: offset, end: offset + Math.min(duration, SPECTROGRAM_SECONDS) } : null
  };
  const native = await measureNativePcm(inputPath, { channels: info.channels, bits: info.bitDepth, sampleRate: info.sampleRate, fft, rangeArgs, signal });
  if (native) {
    report.metrics.clippingPercent = native.clippingPercent;
    report.metrics.dcOffset = Math.max(...native.dcOffsetPerChannel.map(Math.abs));
    report.metrics.dcOffsetPerChannel = native.dcOffsetPerChannel;
    report.metrics.clipSamplesPerChannel = native.clipSamplesPerChannel;
    report.metrics.stereoCorrelation = native.stereoCorrelation;
    report.metrics.stereoBalanceDb = native.stereoBalanceDb;
    report.spectralBalance = { ...native.spectrum, upperBandRegions: native.spectrum.upperBandRegions.map(region => ({
      ...region, start: offset + region.start, end: Math.min(interval.end, offset + region.end)
    })) };
    report.metrics.monoFoldDownRelativeDb = native.monoFoldDownRelativeDb;
    report.nativePcm = { frames: native.frames, rail: native.rail, bitDepth: info.bitDepth };
  }
  const measuredUnits = { peakDb: 'dBFS', truePeakDb: 'dBTP', lufs: 'LUFS', lra: 'LU', rmsDb: 'dBFS',
    crestDb: 'dB', dcOffset: 'ratio', silenceTotal: 's', silenceLongest: 's' };
  const estimatedUnits = { noiseFloorDb: 'dBFS', snrDb: 'dB', hfCutoffHz: 'Hz' };
  const sampledUnits = { clippingPercent: '%', clicksPerMinute: '1/min', hum: 'Hz / dB',
    stereoBalanceDb: 'dB', analyzedSeconds: 's' };
  report.provenance = Object.fromEntries(Object.entries(report.metrics).map(([name, value]) => {
    const full = Object.hasOwn(measuredUnits, name);
    const classification = value == null ? 'UNKNOWN' : full || name === 'analyzedSeconds' ? 'MEASURED'
      : Object.hasOwn(estimatedUnits, name) ? 'ESTIMATED' : 'HEURISTIC';
    return [name, {
      classification, unit: measuredUnits[name] ?? estimatedUnits[name] ?? sampledUnits[name] ?? 'ratio',
      algorithmVersion: 3, ...(full ? measured : sampled),
      ...(full ? {} : { limitation: 'Derived from sampled 48 kHz stereo PCM; may miss events outside the sampled ranges.' })
    }];
  }));
  if (native) {
    for (const metric of ['clippingPercent', 'clipSamplesPerChannel', 'dcOffset', 'dcOffsetPerChannel', 'stereoCorrelation', 'stereoBalanceDb', 'monoFoldDownRelativeDb']) {
      report.provenance[metric] = { classification: report.metrics[metric] === null ? 'UNKNOWN' : 'MEASURED',
        unit: { clippingPercent: '%', clipSamplesPerChannel: 'samples', stereoBalanceDb: 'dB', monoFoldDownRelativeDb: 'dB' }[metric] ?? 'ratio',
        method: 'Full native PCM decode, per-channel sample accumulation', ...interval, algorithmVersion: 4 };
    }
  }
  let cumulative = 0;
  const quantiles = [];
  for (let i = 0; i < shortTermBins.length && shortTermCount; i++) {
    cumulative += shortTermBins[i];
    while (quantiles.length < 3 && cumulative >= Math.ceil(shortTermCount * [.1, .5, .95][quantiles.length])) {
      quantiles.push(i / 10 - 100);
    }
  }
  report.shortTerm = { classification: shortTermCount ? 'MEASURED' : 'UNKNOWN', frames: shortTermCount,
    method: 'EBU R128 3-second windows; floor excluded; 0.1 LU histogram', ...interval,
    p10: quantiles[0] ?? null, median: quantiles[1] ?? null, p95: quantiles[2] ?? null };
  progress(100, 'Đã phân tích xong');
  return report;
}

export async function analyzeReference({ inputPaths, outputDir, signal, progress = () => {} }) {
  if (!Array.isArray(inputPaths) || inputPaths.length < 1 || inputPaths.length > 3) throw new Error('Cần 1–3 file reference.');
  await mkdir(outputDir, { recursive: true });
  const centers = Array.from({ length: 31 }, (_, index) => 20 * Math.pow(2, index / 3));
  const perFile = [];
  for (const [fileIndex, inputPath] of inputPaths.entries()) {
    signal?.throwIfAborted();
    progress(5 + fileIndex / inputPaths.length * 65, `Đang phân tích reference ${fileIndex + 1}/${inputPaths.length}`);
    const stderr = await runFFmpegCapture([...audioInputArgs(inputPath), '-vn', '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose,astats=metadata=0:reset=0', '-f', 'null', '-'], signal);
    const info = parseInfo(stderr); const loudness = parseLoudness(stderr); const overall = parseOverall(stderr);
    const sourceDuration = Number(info.duration);
    if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new Error('Không đọc được thời lượng file reference.');
    const duration = sourceDuration;
    const length = Math.min(SEGMENT_SECONDS, duration);
    const starts = duration <= length + .1 ? [0] : [...new Set([0, Math.max(0, (duration - length) / 2), Math.max(0, duration - length)].map(value => +value.toFixed(2)))];
    let powerSum = null; let frames = 0; const correlations = [];
    for (const [index, start] of starts.entries()) {
      signal?.throwIfAborted();
      const pcmPath = path.join(outputDir, `reference-${fileIndex}-${index}.f32`);
      await runFFmpegCapture(['-ss', String(start), '-t', String(length), ...audioInputArgs(inputPath), '-vn', '-map', '0:a:0', '-ac', '2', '-ar', String(RATE), '-f', 'f32le', '-y', pcmPath], signal);
      const bytes = await readFile(pcmPath); await rm(pcmPath, { force: true });
      const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      const mono = new Float32Array(samples.length / 2);
      for (let sample = 0; sample < mono.length; sample++) mono[sample] = (samples[sample * 2] + samples[sample * 2 + 1]) / 2;
      const power = spectrumOf(mono, signal);
      if (power) {
        if (!powerSum) powerSum = new Float64Array(power.length);
        for (let bin = 0; bin < power.length; bin++) powerSum[bin] += power[bin];
        frames++;
      }
      const stereo = stereoStatistics(samples, signal); if (Number.isFinite(stereo.correlation)) correlations.push(stereo.correlation);
      progress(5 + ((fileIndex + (index + 1) / starts.length) / inputPaths.length) * 65, `Đang phân tích reference ${fileIndex + 1}/${inputPaths.length}`);
    }
    if (!powerSum || !frames) throw new Error('Không đủ dữ liệu để phân tích reference.');
    for (let bin = 0; bin < powerSum.length; bin++) powerSum[bin] /= frames;
    const rawBands = centers.map(center => db(bandPower(powerSum, center / Math.pow(2, 1 / 6), center * Math.pow(2, 1 / 6))));
    const mid = rawBands.filter((value, index) => centers[index] >= 200 && centers[index] <= 4000);
    const midMean = mid.length ? mid.reduce((sum, value) => sum + value, 0) / mid.length : 0;
    const bands = centers.map((center, index) => ({ center: +center.toFixed(1), db: +(rawBands[index] - midMean).toFixed(2) }));
    perFile.push({ lufs: loudness.lufs, lra: loudness.lra, truePeakDb: loudness.truePeakDb, crestDb: overall.peakDb !== null && overall.rmsDb !== null ? overall.peakDb - overall.rmsDb : null, stereoCorrelation: correlations.length ? correlations.sort((a, b) => a - b)[Math.floor(correlations.length / 2)] : null, bands, name: path.basename(inputPath) });
  }
  const average = values => { const finite = values.filter(Number.isFinite); return finite.length ? finite.reduce((sum, value) => sum + value, 0) / finite.length : null; };
  const bands = centers.map((center, index) => ({ center: +center.toFixed(1), db: +average(perFile.map(item => item.bands[index].db)).toFixed(2) }));
  const points = bands.map(item => [Math.log2(item.center), item.db]);
  const meanX = average(points.map(point => point[0])); const meanY = average(points.map(point => point[1]));
  const variance = points.reduce((sum, point) => sum + (point[0] - meanX) ** 2, 0);
  const covariance = points.reduce((sum, point) => sum + (point[0] - meanX) * (point[1] - meanY), 0);
  const truePeaks = perFile.map(item => item.truePeakDb).filter(Number.isFinite);
  progress(94, 'Đang lưu reference profile');
  return {
    lufs: average(perFile.map(item => item.lufs)), lra: average(perFile.map(item => item.lra)),
    truePeakDb: truePeaks.length ? Math.max(...truePeaks) : null, crestDb: average(perFile.map(item => item.crestDb)),
    stereoCorrelation: average(perFile.map(item => item.stereoCorrelation)), bands,
    tiltDbPerOct: variance > 1e-9 ? +(covariance / variance).toFixed(2) : null,
    sources: perFile.map(item => ({ name: item.name }))
  };
}
