import { spawn } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { link, rm } from 'node:fs/promises';
import ffmpeg from 'ffmpeg-static';

const TARGET_LRA = 11;
const FORMATS = {
  wav16: { extension: 'wav', label: 'WAV 16-bit', codec: ['pcm_s16le'] },
  wav24: { extension: 'wav', label: 'WAV 24-bit', codec: ['pcm_s24le'] },
  wavFloat32: { extension: 'wav', label: 'WAV Float32', codec: ['pcm_f32le'] },
  flac: { extension: 'flac', label: 'FLAC 24-bit', codec: ['flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', '-frame_size', '4096'] }
};

export function masterFormat(format) {
  if (!Object.hasOwn(FORMATS, format)) throw new Error('Định dạng xuất không hợp lệ.');
  return FORMATS[format];
}
const ALLOWED_TARGETS = [-23, -16, -14];
const ALLOWED_TRUE_PEAKS = [-1, -1.5, -2];

function runFFmpegCapture(args, signal, onTime) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], { windowsHide: true, signal });
    let stdout = ''; let stderr = ''; let head = '';
    child.stdout.on('data', chunk => {
      stdout += chunk; const lines = stdout.split(/\r?\n/); stdout = lines.pop() || '';
      for (const line of lines) { const match = /^out_time_us=(\d+)/.exec(line); if (match && onTime) onTime(Number(match[1]) / 1e6); }
    });
    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      if (head.length < 30000) head += text.slice(0, 30000 - head.length);
      stderr = (stderr + text).slice(-1000000);
    });
    let spawnError;
    child.on('error', error => { spawnError = error; });
    child.on('close', code => code === 0 && !spawnError ? resolve(`${head}\n${stderr}`) : reject(spawnError || new Error(signal?.aborted ? 'Đã hủy tác vụ.' : (stderr.slice(-1500) || `FFmpeg dừng (${code}).`))));
  });
}

function parseDuration(text) {
  const match = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(text);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
}

function parseLoudnorm(text) {
  const matches = [...text.matchAll(/\{\s*"input_i"[\s\S]*?\}/g)];
  if (!matches.length) return null;
  try {
    const value = JSON.parse(matches.at(-1)[0]);
    const numeric = key => {
      const parsed = Number(value[key]);
      return Number.isFinite(parsed) ? parsed : null;
    };
    return {
      lufs: numeric('input_i'), truePeak: numeric('input_tp'), lra: numeric('input_lra'), thresh: numeric('input_thresh'),
      outputLufs: numeric('output_i'), outputTruePeak: numeric('output_tp'), outputLra: numeric('output_lra'),
      offset: numeric('target_offset'), normalization: String(value.normalization_type || '')
    };
  } catch {
    return null;
  }
}

function validate({ targetLufs, truePeak }) {
  if (targetLufs !== null && (!Number.isFinite(targetLufs) || !ALLOWED_TARGETS.includes(targetLufs))) {
    throw new Error('Mức loudness mục tiêu phải là -14, -16 hoặc -23 LUFS.');
  }
  if (!Number.isFinite(truePeak) || !ALLOWED_TRUE_PEAKS.includes(truePeak)) {
    throw new Error('True peak mục tiêu phải là -1, -1,5 hoặc -2 dBTP.');
  }
}

export async function masterAudio({ inputPath, outputPath, targetLufs = -14, truePeak = -1.5, signal, format = 'wav24', onProgress = () => {} }) {
  if (!ffmpeg) throw new Error('Không tìm thấy FFmpeg để chuẩn hóa âm lượng.');
  if (typeof inputPath !== 'string' || !inputPath) throw new Error('File nguồn không hợp lệ.');
  if (typeof outputPath !== 'string' || !outputPath) throw new Error('File kết quả không hợp lệ.');
  validate({ targetLufs, truePeak });
  const encoding = masterFormat(format);

  onProgress(6, 'Đang đo loudness và true peak');
  const measure = (file, target) => runFFmpegCapture([
    '-i', file, '-vn', '-map', '0:a:0',
    '-af', `loudnorm=I=${target}:TP=${truePeak}:LRA=${TARGET_LRA}:print_format=json`,
    '-f', 'null', '-'
  ], signal);
  const firstPass = await measure(inputPath, targetLufs ?? -14);
  if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
  let measured = parseLoudnorm(firstPass);
  if (!measured) throw new Error('Không đọc được kết quả đo loudness. Hãy kiểm tra file âm thanh.');
  if (measured.lufs === null || measured.truePeak === null || measured.lra === null || measured.thresh === null) {
    throw new Error('File quá yên tĩnh hoặc không đủ dữ liệu để chuẩn hóa âm lượng.');
  }
  const target = targetLufs === null ? Math.min(-5, measured.lufs) : targetLufs;
  if (!Number.isFinite(target) || target > -5 || target < -70) throw new Error('Không xác định được mức loudness phù hợp cho file này.');

  if (targetLufs === null && target !== -14) measured = parseLoudnorm(await measure(inputPath, target));
  if (!measured || [measured.lufs, measured.truePeak, measured.lra, measured.thresh, measured.offset].some(value => value === null)) {
    throw new Error("Không đo được thông số chuẩn hóa theo mục tiêu.");
  }
  const sampleRate = Number(/Stream #.*Audio:.*?,\s*(\d+) Hz/.exec(firstPass)?.[1]);
  if (!sampleRate) throw new Error("Không đọc được tần số lấy mẫu.");
  const temporary = `${outputPath}.${randomUUID()}.part`;
  try {
    onProgress(50, targetLufs === null ? 'Đang giữ loudness và hạ true peak' : `Đang đưa về ${target} LUFS`);
    const filter = `loudnorm=I=${target}:TP=${truePeak}:LRA=${TARGET_LRA}:measured_I=${measured.lufs}:measured_TP=${measured.truePeak}:measured_LRA=${measured.lra}:measured_thresh=${measured.thresh}:offset=${measured.offset ?? 0}:linear=true:print_format=json`;
    const secondArgs = [
      '-y', '-i', inputPath, '-vn', '-map', '0:a:0', '-af', filter,
      '-ar', String(sampleRate), '-c:a', ...encoding.codec, '-f', encoding.extension, temporary
    ];
    const duration = parseDuration(firstPass) || 1;
    const secondPass = await runFFmpegCapture(secondArgs, signal, time => {
      onProgress(50 + Math.max(0, Math.min(1, time / duration)) * 44, 'Đang áp dụng limiter và ghi WAV');
    });
    if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
    onProgress(95, "Đang đo lại file đã xuất");
    const after = parseLoudnorm(await measure(temporary, target));
    if (!after || [after.lufs, after.truePeak, after.lra].some(value => value === null)) throw new Error('Đã tạo WAV nhưng không đọc được kết quả sau chuẩn hóa.');
    signal?.throwIfAborted();
    await link(temporary, outputPath);
    const deviation = { lufs: after.lufs - target, truePeak: after.truePeak - truePeak };
    return {
      sampleRate, effectiveTargetLufs: target, deviation,
      withinTarget: Math.abs(deviation.lufs) <= .5 && deviation.truePeak <= 0,
      filename: path.basename(outputPath),
      targetLufs: targetLufs === null ? null : target,
      truePeak,
      normalization: parseLoudnorm(secondPass)?.normalization || '',
      before: { lufs: measured.lufs, truePeak: measured.truePeak, lra: measured.lra },
      after: { lufs: after.lufs, truePeak: after.truePeak, lra: after.lra }
    };
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}
