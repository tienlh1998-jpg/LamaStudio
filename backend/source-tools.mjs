import { audioInputArgs, audioOutputArgs } from './audio-format.mjs';
import { spawn } from 'node:child_process';
import { copyFile, link, mkdir, rename, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import ffmpeg from './ffmpeg-runtime.mjs';
import { processDenoise } from './audio-filters.mjs';
import { masterAudio } from './audio-master.mjs';
import { analyzeReference } from './audio-analysis.mjs';
import { precisionSafety } from './precision-safety.mjs';
import { compileEffect, isStereoEffect, normalizeSteps } from './effect-registry.mjs';
import { atomicJson, syncFile } from './project-store.mjs';

function capture(args, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-nostats', ...args], { windowsHide: true, signal });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-1000000); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(stderr) : reject(new Error(signal?.aborted ? 'Đã hủy tác vụ.' : (stderr.slice(-1200) || `FFmpeg dừng (${code}).`))));
  });
}

function number(pattern, text, fallback = null) {
  const matches = [...text.matchAll(pattern)]; const value = matches.length ? Number(matches.at(-1)[1]) : NaN;
  return Number.isFinite(value) ? value : fallback;
}

export async function renderVersion({ takePath, steps, outputPath, workDir, signal, referenceProfiles = new Map(), onProgress = () => {}, runFFmpeg }) {
  if (typeof runFFmpeg !== 'function') throw new Error('Bộ xử lý âm thanh chưa sẵn sàng.');
  steps = normalizeSteps(steps);
  await mkdir(workDir, { recursive: true });
  await mkdir(path.dirname(outputPath), { recursive: true });
  let current = takePath;
  if (steps.some(step => step.enabled && step.region)) {
    const { duration } = await quickMetrics(takePath, signal);
    if (duration === null || steps.some(step => step.enabled && step.region?.end > duration + .005)) {
      throw Object.assign(new Error('Vùng áp dụng vượt thời lượng nguồn.'), { status: 400 });
    }
  }
  for (const [index, step] of steps.entries()) {
    signal?.throwIfAborted();
    if (!step.enabled) continue;
    const output = path.join(workDir, `step-${index}.wav`);
    const mappedProgress = (value, message) => {
      const ratio = Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Number(value))) / 100 : 0;
      onProgress(5 + ((index + ratio) / steps.length) * 75, message || `Đang xử lý bước ${index + 1}/${steps.length}`);
    };
    const effect = compileEffect(step);
    if (effect) {
      if (step.type === 'precisionTonalRepair') {
        const info = await capture([...audioInputArgs(current), '-t', '0', '-map', '0:a:0', '-f', 'null', '-'], signal);
        precisionSafety(step, Number(/Audio:[^\r\n]*?, (\d+) Hz/.exec(info)?.[1]));
      }
      if (isStereoEffect(step)) {
        const info = await capture([...audioInputArgs(current), '-t', '0', '-map', '0:a:0', '-f', 'null', '-'], signal);
        if (!/Stream #.*Audio:.*?,\s*stereo(?:,|\s)/.test(info)) throw new Error('Stereo effects require a stereo source.');
      }
      await runFFmpeg(['-y', ...audioInputArgs(current), '-map', '0:a:0', '-vn', '-af', effect, ...audioOutputArgs('wavFloat32'), output], signal, {
        progressStart: 0, progressEnd: 97, message: step.type, onProgress: mappedProgress
      });
    } else if (step.type === 'denoise') {
      await processDenoise({ inputPath: current, outputPath: output, strength: step.strength, intermediate: true, runFFmpeg, signal, onProgress: mappedProgress });
    } else if (step.type === 'deharsh') {
      const { mode, strength, frequency } = step;
      const cut = (center, q, maxDb) => `equalizer=f=${center}:t=q:w=${q}:g=${(-maxDb * strength).toFixed(2)}:r=f64`;
      const filters = mode === 'whistle' ? [cut(frequency, 9, 12)] : [cut(3200, 1.4, 3), cut(6700, 2, 4)];
      const filter = strength ? filters.join(',') : 'anull';
      await runFFmpeg(['-y', ...audioInputArgs(current), '-map', '0:a:0', '-vn', '-af', filter, ...audioOutputArgs('wavFloat32'), output], signal, {
        progressStart: 0, progressEnd: 95, message: 'Đang giảm gắt / tiếng rít', onProgress: mappedProgress
      });
    } else if (step.type === 'loudnorm') {
      await masterAudio({ inputPath: current, outputPath: output, targetLufs: step.targetLufs, truePeak: step.truePeak, format: 'wavFloat32', signal, onProgress: mappedProgress });
    } else if (step.type === 'matchEq') {
      const profile = referenceProfiles instanceof Map ? referenceProfiles.get(step.profileId) : referenceProfiles?.[step.profileId];
      if (!profile?.bands?.length) throw new Error('Không tìm thấy reference profile cho bước Match EQ.');
      onProgress(5 + index / steps.length * 75, 'Đang phân tích dải tần target');
      const target = await analyzeReference({ inputPaths: [current], outputDir: path.join(workDir, `match-${index}`), signal, progress: mappedProgress });
      const centers = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
      const bandAt = (bands, center) => {
        const points = bands.map(item => ({ x: Math.log2(item.center), y: item.db })).filter(item => Number.isFinite(item.x) && Number.isFinite(item.y));
        if (!points.length) return null;
        if (center <= Math.pow(2, points[0].x)) return points[0].y;
        if (center >= Math.pow(2, points.at(-1).x)) return points.at(-1).y;
        const x = Math.log2(center); const upper = points.findIndex(item => item.x >= x); const a = points[Math.max(0, upper - 1)]; const b = points[upper] || a;
        return b.x === a.x ? a.y : a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
      };
      const raw = centers.map(center => { const ref = bandAt(profile.bands, center); const own = bandAt(target.bands, center); return Number.isFinite(ref) && Number.isFinite(own) ? Math.max(-9, Math.min(9, (ref - own) * step.strength)) : 0; });
      const smoothed = raw.map((value, bandIndex) => { const slice = raw.slice(Math.max(0, bandIndex - 1), Math.min(raw.length, bandIndex + 2)); return slice.reduce((sum, item) => sum + item, 0) / slice.length; }).map(value => Math.round(value * 10) / 10);
      const filters = centers.map((center, bandIndex) => ({ center, gain: smoothed[bandIndex] })).filter(item => Math.abs(item.gain) >= .5).map(item => `equalizer=f=${item.center}:width_type=o:width=1.5:g=${item.gain}`).join(',');
      await runFFmpeg(['-y', ...audioInputArgs(current), '-map', '0:a:0', '-af', filters || 'anull', ...audioOutputArgs('wavFloat32'), output], signal, { progressStart: 5 + index / steps.length * 75, progressEnd: 5 + (index + .9) / steps.length * 75, message: 'Đang áp dụng Match EQ', onProgress });
    } else throw new Error('Bước xử lý không hợp lệ.');
    let next = output;
    if (step.region) {
      next = path.join(workDir, `region-${index}.wav`);
      const { start, end } = step.region;
      const fade = .01;
      const graph = [
        '[0:a:0]asplit=2[before_in][after_in]',
        `[before_in]atrim=end=${start + fade},asetpts=PTS-STARTPTS[before]`,
        `[1:a:0]atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS[wet]`,
        `[after_in]atrim=start=${end - fade},asetpts=PTS-STARTPTS[after]`,
        `[before][wet]acrossfade=d=${fade}:c1=tri:c2=tri[entry]`,
        `[entry][after]acrossfade=d=${fade}:c1=tri:c2=tri[out]`
      ].join(';');
      await runFFmpeg(['-n', ...audioInputArgs(current), ...audioInputArgs(output), '-filter_complex', graph,
        '-map', '[out]', ...audioOutputArgs('wavFloat32'), next], signal);
      await rm(output, { force: true });
    }
    if (current !== takePath) await rm(current, { force: true });
    current = next;
  }
  signal?.throwIfAborted();
  onProgress(84, 'Đang chuẩn hóa WAV 24-bit');
  const temporary = `${outputPath}.${randomUUID()}.part`;
  try {
    await runFFmpeg(['-y', ...audioInputArgs(current), '-map', '0:a:0', '-vn', ...audioOutputArgs('wav24'), temporary], signal, { progressStart: 84, progressEnd: 97, message: 'Đang chuẩn hóa WAV 24-bit', onProgress });
    signal?.throwIfAborted();
    await link(temporary, outputPath);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
  onProgress(100, 'Version đã sẵn sàng');
}

export async function audioMetadata(inputPath, signal) {
  const stderr = await capture([...audioInputArgs(inputPath), '-map', '0:a:0', '-t', '0', '-f', 'null', '-'], signal);
  const audio = /Stream #.*Audio:[^\r\n]*/.exec(stderr)?.[0] ?? '';
  const sampleRate = Number(/, (\d+) Hz/.exec(audio)?.[1]);
  const channels = /, mono,/.test(audio) ? 1 : /, stereo,/.test(audio) ? 2 : Number(/, (\d+) channels,/.exec(audio)?.[1]);
  if (!sampleRate || !channels) throw new Error('Could not determine PCM audio layout.');
  return { sampleRate, channels };
}

export async function quickMetrics(inputPath, signal, rawPcm) {
  const input = rawPcm
    ? ['-f', 'f32le', '-ar', String(rawPcm.sampleRate), '-ac', String(rawPcm.channels), '-i', inputPath]
    : audioInputArgs(inputPath);
  const stderr = await capture([...input, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose,astats=metadata=0:reset=0', '-f', 'null', '-'], signal);
  const durationMatch = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(stderr);
  const duration = durationMatch ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]) : null;
  const lufs = number(/I:\s*(-?[\d.]+|-inf) LUFS/g, stderr);
  const truePeakDb = number(/Peak:\s*(-?[\d.]+|-inf) dBFS/g, stderr);
  const overall = stderr.lastIndexOf('Overall') >= 0 ? stderr.slice(stderr.lastIndexOf('Overall')) : stderr;
  const peakDb = number(/Peak level dB:\s*(-?[\d.]+|-inf)/g, overall);
  const rmsDb = number(/RMS level dB:\s*(-?[\d.]+|-inf)/g, overall);
  const frames = number(/Number of samples:\s*(\d+)/g, overall);
  return { lufs: truePeakDb === null ? null : lufs, truePeakDb, crestDb: peakDb !== null && rmsDb !== null ? peakDb - rmsDb : null, duration, frames };
}

export async function adoptVersion({ versionPath, mediaRoot, name, id = randomUUID(), journal, event }) {
  const destination = path.join(mediaRoot, id + '.bin'); const temporary = destination + '.part';
  await mkdir(mediaRoot, { recursive: true });
  const info = await stat(versionPath);
  const safeName = String(name || 'Nguồn nhạc - master.wav').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 200) || 'Nguồn nhạc - master.wav';
  const metadata = { id, name: safeName, type: 'audio/wav', size: info.size };
  const result = { ...metadata, url: `/api/media/${id}` };
  const primary = path.join(mediaRoot, id + '.json');
  const stage = async () => {
    await copyFile(versionPath, temporary);
    await syncFile(temporary);
    await rename(temporary, destination);
  };
  if (journal) {
    const outcome = await journal.publish({ primary, value: metadata, stage, assets: [destination],
      rollback: [temporary, destination], event: { ...event, assetId: id } });
    return outcome.pending ? { ...result, reconciliationRequired: true } : result;
  }
  try {
    await stage();
    await atomicJson(primary, metadata);
    return result;
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    await rm(destination, { force: true }).catch(() => {});
    throw error;
  }
}
