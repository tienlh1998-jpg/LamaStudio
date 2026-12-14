import { readFile, rm } from 'node:fs/promises';

const WINDOW_SECONDS = 2;
const RATE = 8000;

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
const db = value => value > 1e-10 ? 20 * Math.log10(value) : -100;
const round = value => Math.round(value * 10) / 10;

export function sectionFlags(energy) {
  if (!energy.length) return [];
  const flags = []; const levels = energy.map(item => item.rmsDb);
  const overall = median(levels);
  const add = (type, severity, start, end, message) => flags.push({ type, severity, start: +start.toFixed(1), end: +end.toFixed(1), message });
  for (let index = 0; index + 2 < levels.length; index++) {
    const values = levels.slice(index, index + 3);
    if (Math.max(...values) - Math.min(...values) < 1.5 && values.every(value => value < overall + 2)) {
      const end = energy[index + 2].t + WINDOW_SECONDS;
      if (!flags.some(flag => flag.type === 'flatEnergy' && index * WINDOW_SECONDS <= flag.end)) add('flatEnergy', 'info', index * WINDOW_SECONDS, end, 'Năng lượng khá phẳng trong một đoạn; kiểm tra xem có thiếu cao trào không.');
    }
  }
  for (let index = 4; index < levels.length; index += 4) {
    const before = median(levels.slice(Math.max(0, index - 4), index)); const after = median(levels.slice(index, Math.min(levels.length, index + 4)));
    if (before !== null && after !== null && Math.abs(after - before) > 6) add('levelJump', 'warn', Math.max(0, (index - 2) * WINDOW_SECONDS), (index + 2) * WINDOW_SECONDS, `Mức năng lượng đổi ${Math.abs(after - before).toFixed(1)} dB quanh mốc này.`);
  }
  const last = energy.at(-1); const previous = energy.slice(-Math.max(2, Math.ceil(30 / WINDOW_SECONDS / 2))); const previousMean = median(previous.map(item => item.rmsDb));
  if (last && previousMean !== null && previousMean - last.rmsDb > 12) add('abruptEnd', 'warn', Math.max(0, last.t - 1), last.t + WINDOW_SECONDS, 'Âm lượng giảm mạnh ở cuối bài; kiểm tra fade-out hoặc điểm cắt.');
  const tail = energy.slice(-Math.ceil(8 / WINDOW_SECONDS / 2)).map(item => item.rmsDb);
  if (tail.length >= 2 && tail.at(-1) >= tail[0] - .5) add('noFade', 'info', Math.max(0, last.t - 8), last.t + WINDOW_SECONDS, 'Không thấy fade-out rõ trong 8 giây cuối.');
  const intro = energy.slice(0, Math.ceil(20 / WINDOW_SECONDS)).map(item => item.rmsDb);
  if (intro.length && median(intro) < overall - 6) add('longIntro', 'info', 0, Math.min(20, energy.length * WINDOW_SECONDS), 'Đoạn mở đầu khá nhỏ so với phần còn lại.');
  return flags;
}

export async function analyzeSections({ inputPath, tempPath, runFFmpeg, signal, onProgress = () => {} }) {
  onProgress(10, 'Đang giải mã audio cho section report');
  let samples;
  try {
    await runFFmpeg(['-y', '-i', inputPath, '-vn', '-ac', '1', '-ar', String(RATE), '-t', '600', '-f', 'f32le', tempPath], signal, { progressStart: 10, progressEnd: 65, message: 'Đang giải mã audio cho section report', onProgress });
    const bytes = await readFile(tempPath); samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  } finally { await rm(tempPath, { force: true }).catch(() => {}); }
  const size = WINDOW_SECONDS * RATE; const energy = [];
  for (let offset = 0; offset < samples.length; offset += size) {
    const end = Math.min(samples.length, offset + size); let sum = 0; let peak = 0;
    for (let index = offset; index < end; index++) { const value = samples[index]; sum += value * value; peak = Math.max(peak, Math.abs(value)); }
    const rms = Math.sqrt(sum / Math.max(1, end - offset));
    energy.push({ t: offset / RATE, rms: +rms.toFixed(6), rmsDb: +round(db(rms)).toFixed(1), crestDb: +round(db(peak) - db(rms)).toFixed(1) });
  }
  onProgress(90, 'Đang tổng hợp section');
  const flags = sectionFlags(energy);
  return { duration: energy.length * WINDOW_SECONDS, windowSeconds: WINDOW_SECONDS, energy, flags };
}
