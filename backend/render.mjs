import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import ffmpeg from './ffmpeg-runtime.mjs';

export async function browserPath() {
  const candidates = [process.env.LUMA_BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean);
  for (const candidate of candidates) { try { await access(candidate); return candidate; } catch {} }
  throw new Error('Cần Microsoft Edge hoặc Chrome để render. Có thể đặt biến LUMA_BROWSER tới file trình duyệt.');
}

export function runFFmpeg(args, signal, options = {}) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now(); const label = options.message || 'FFmpeg đang xử lý';
    const progressArgs = options.onProgress ? ['-loglevel', 'info', '-progress', 'pipe:2', '-nostats'] : ['-loglevel', 'error'];
    const child = spawn(ffmpeg, ['-hide_banner', ...progressArgs, '-threads', '4', ...args], { windowsHide: true, signal, cwd: options.cwd });
    let diagnostics = ''; let pending = ''; let duration = Number(options.duration) || 0; let lastActivity = 0;
    let currentProgress = Number.isFinite(options.progressStart) ? options.progressStart : 0;
    const emitProgress = outTime => {
      const now = Date.now(); if (!options.onProgress || now - lastActivity < 250) return;
      lastActivity = now;
      const elapsed = Math.floor((now - startedAt) / 1000);
      if (duration > 0) {
        const ratio = Math.max(0, Math.min(.995, outTime / (duration * 1_000_000)));
        const start = Number.isFinite(options.progressStart) ? options.progressStart : 0;
        const end = Number.isFinite(options.progressEnd) ? options.progressEnd : 95;
        currentProgress = Math.max(currentProgress, Math.min(end, start + (end - start) * ratio));
        options.onProgress(currentProgress, `${label} · ${elapsed}s`);
      } else options.onProgress(undefined, `${label} · ${elapsed}s`);
    };
    const handleLine = line => {
      const durationMatch = line.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
      if (durationMatch && !Number(options.duration)) duration = Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3]);
      const outputTime = line.match(/^out_time_(?:us|ms)=(\d+)/);
      if (outputTime) { emitProgress(Number(outputTime[1])); return; }
      if (/^(?:frame|fps|stream_|bitrate|total_size|out_time=|dup_frames|drop_frames|speed|progress)=/.test(line)) return;
      if (line.trim()) diagnostics = (diagnostics + line + '\n').slice(-4000);
    };
    child.stderr.on('data', chunk => {
      pending += chunk.toString(); const lines = pending.split(/\r?\n/); pending = lines.pop() || '';
      for (const line of lines) handleLine(line);
    });
    const heartbeat = options.onProgress ? setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      options.onProgress(undefined, `${label} · ${elapsed}s`);
    }, 1000) : null;
    let processError;
    child.on('error', error => { processError = error; if (heartbeat) clearInterval(heartbeat); });
    child.on('close', code => {
      if (heartbeat) clearInterval(heartbeat); if (pending) handleLine(pending);
      if (processError) { reject(processError); return; }
      code === 0 && !signal?.aborted ? resolve() : reject(new Error(signal?.aborted ? 'Đã hủy tác vụ.' : `FFmpeg: ${diagnostics.trim() || code}`));
    });
  });
}

function spectrumAt(samples, time) {
  const size = 512; const real = new Float64Array(size); const imaginary = new Float64Array(size);
  const offset = Math.floor(time * 16000);
  for (let index = 0; index < size; index++) real[index] = (samples[offset + index] || 0) * (.5 - .5 * Math.cos(2 * Math.PI * index / (size - 1)));
  for (let index = 1, reversed = 0; index < size; index++) {
    let bit = size >> 1;
    while (reversed & bit) { reversed ^= bit; bit >>= 1; } reversed ^= bit;
    if (index < reversed) [real[index], real[reversed]] = [real[reversed], real[index]];
  }
  for (let length = 2; length <= size; length <<= 1) {
    const angle = -2 * Math.PI / length;
    for (let start = 0; start < size; start += length) {
      for (let index = 0; index < length / 2; index++) {
        const cosine = Math.cos(angle * index); const sine = Math.sin(angle * index); const other = start + index + length / 2; const current = start + index;
        const nextReal = real[other] * cosine - imaginary[other] * sine; const nextImaginary = real[other] * sine + imaginary[other] * cosine;
        real[other] = real[current] - nextReal; imaginary[other] = imaginary[current] - nextImaginary; real[current] += nextReal; imaginary[current] += nextImaginary;
      }
    }
  }
  return Array.from({ length: size / 2 }, (_, index) => {
    const decibels = 20 * Math.log10(Math.max(1e-8, Math.hypot(real[index], imaginary[index]) / size));
    return Math.round(Math.max(0, Math.min(255, (decibels + 100) / 70 * 255)));
  });
}

export async function renderVideo({ project, audioTracks, pcmPath, outputPath, start, end, resolution, fps, origin }, progress, signal) {
  if (!Array.isArray(audioTracks) || !audioTracks.length) throw new Error('Chưa có track âm thanh nào đang bật để xuất.');
  const duration = end - start;
  const executablePath = await browserPath();
  const dimensions = project.aspectRatio === '9:16' ? [resolution, Math.round(resolution * 16 / 9 / 2) * 2] : project.aspectRatio === '1:1' ? [resolution, resolution] : [Math.round(resolution * 16 / 9 / 2) * 2, resolution];
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-background-timer-throttling'] });
  const abortBrowser = () => { browser.close().catch(() => {}); };
  signal.addEventListener('abort', abortBrowser, { once: true });
  let encoder;
  try {
    signal.throwIfAborted();
    const buffer = await readFile(pcmPath); const samples = new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
    const page = await browser.newPage({ viewport: { width: dimensions[0], height: dimensions[1] }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    await page.goto(`${origin}/render.html`); await page.waitForFunction(() => window.rendererReady);
    await page.evaluate(value => window.prepareRender(value), project);
    progress(5, 'Đã chuẩn bị khung hình · đang render bằng CPU');
    const audioInputs = audioTracks.flatMap(track => ['-ss', String(start), '-i', track.path]);
    let audioArgs;
    if (audioTracks.length === 1) {
      audioArgs = ['-map', '0:v:0', '-map', '1:a:0', '-af', `volume=${audioTracks[0].gain}`];
    }
    else {
      const inputs = audioTracks.map((_, index) => `[${index + 1}:a]aresample=48000,atrim=duration=${duration.toFixed(3)},asetpts=PTS-STARTPTS[a${index}]`);
      const labels = audioTracks.map((_, index) => `[a${index}]`).join('');
      const weights = audioTracks.map(track => track.gain).join(' ');
      const filter = `${inputs.join(';')};${labels}amix=inputs=${audioTracks.length}:weights='${weights}':duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=${duration.toFixed(3)},atrim=duration=${duration.toFixed(3)}[aout]`;
      audioArgs = ['-filter_complex', filter, '-map', '0:v:0', '-map', '[aout]'];
    }
    encoder = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-i', 'pipe:0', ...audioInputs, ...audioArgs, '-t', String(duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-threads', '4', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outputPath], { windowsHide: true, signal });
    let errorText = ''; let exitCode;
    encoder.stdin.on('error', () => {});
    encoder.stderr.on('data', chunk => { errorText = (errorText + chunk).slice(-4000); });
    const completion = new Promise((resolve, reject) => {
      encoder.on('error', reject); encoder.on('close', code => { exitCode = code; code === 0 ? resolve() : reject(new Error(signal.aborted ? 'Đã hủy tác vụ.' : errorText || `Encoder: ${code}`)); });
    });
    completion.catch(() => {});
    const frames = Math.ceil((end - start) * fps);
    for (let frame = 0; frame < frames; frame++) {
      signal.throwIfAborted(); if (exitCode !== undefined) throw new Error(errorText || 'Encoder đã dừng trước khi render xong.');
      const time = start + frame / fps;
      await page.evaluate(({ time, spectrum }) => window.renderFrame(time, spectrum), { time, spectrum: spectrumAt(samples, time) });
      const image = await page.screenshot({ type: 'png', animations: 'disabled' });
      if (!encoder.stdin.write(image)) await Promise.race([once(encoder.stdin, 'drain'), completion]);
      if (frame % Math.max(1, Math.floor(fps / 2)) === 0) progress(5 + Math.round(frame / frames * 91), `Đang xuất khung ${frame + 1}/${frames} · ${dimensions.join('×')} · ${fps} fps`);
    }
    encoder.stdin.end(); progress(97, 'Đang hoàn tất âm thanh và đóng gói MP4'); await completion;
    return { filename: 'Minh-Am-Studio-video.mp4', width: dimensions[0], height: dimensions[1], fps, duration: end - start };
  } finally {
    signal.removeEventListener('abort', abortBrowser);
    if (encoder && encoder.exitCode === null) encoder.kill();
    await browser.close();
  }
}
