import { readFile } from 'node:fs/promises';

const RATE = 8000;
const WINDOW = 400; // 50 ms

function envelope(samples) {
  const values = [];
  for (let offset = 0; offset + WINDOW <= samples.length; offset += WINDOW) {
    let sum = 0;
    for (let index = offset; index < offset + WINDOW; index++) sum += samples[index] * samples[index];
    values.push(Math.sqrt(sum / WINDOW));
  }
  return values;
}

function align(reference, target, maxSeconds = 10) {
  const maxLag = Math.min(Math.floor(maxSeconds * RATE / WINDOW), Math.max(0, target.length - 1));
  let bestLag = 0; let best = -Infinity;
  const referenceMean = reference.reduce((sum, value) => sum + value, 0) / Math.max(1, reference.length);
  const targetMean = target.reduce((sum, value) => sum + value, 0) / Math.max(1, target.length);
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sum = 0; let count = 0;
    for (let index = Math.max(0, -lag); index < Math.min(reference.length, target.length - lag); index++) {
      if (index % 2) continue; // fast envelope correlation is enough for alignment
      sum += (reference[index] - referenceMean) * (target[index + lag] - targetMean); count++;
    }
    if (count > 10 && sum > best) { best = sum; bestLag = lag; }
  }
  return bestLag * WINDOW / RATE;
}

export async function compareTakeFiles({ paths, metrics = [], runFFmpeg, workDir, signal, onProgress = () => {} }) {
  if (!Array.isArray(paths) || paths.length < 2 || paths.length > 8) throw new Error('Cần 2–8 take để so sánh.');
  const envelopes = [];
  for (const [index, inputPath] of paths.entries()) {
    signal?.throwIfAborted();
    onProgress(8 + index / paths.length * 72, `Đang giải mã take ${index + 1}/${paths.length}`);
    const output = `${workDir}/compare-${index}.f32`;
    await runFFmpeg(['-y', '-i', inputPath, '-vn', '-ac', '1', '-ar', String(RATE), '-t', '600', '-f', 'f32le', output], signal, { progressStart: 8 + index / paths.length * 72, progressEnd: 8 + (index + 1) / paths.length * 72, message: `Đang giải mã take ${index + 1}/${paths.length}`, onProgress });
    const bytes = await readFile(output); const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    envelopes.push(envelope(samples));
  }
  onProgress(86, 'Đang căn envelope và xếp hạng');
  const reference = envelopes[0]; const results = [];
  for (let index = 0; index < paths.length; index++) {
    const offsetSeconds = index === 0 ? 0 : align(reference, envelopes[index]);
    const metric = metrics[index] || {};
    const lufs = Number.isFinite(metric.lufs) ? metric.lufs : null;
    const truePeak = Number.isFinite(metric.truePeakDb) ? metric.truePeakDb : null;
    const crest = Number.isFinite(metric.crestDb) ? metric.crestDb : null;
    const clipping = Number.isFinite(metric.clippingPercent) ? metric.clippingPercent : 0;
    const warnings = Number.isFinite(metric.warnings) ? metric.warnings : 0;
    const danger = Number.isFinite(metric.danger) ? metric.danger : 0;
    const loudnessScore = lufs === null ? -6 : Math.max(-10, 10 - Math.abs(lufs + 14) * 2);
    const peakScore = truePeak === null ? 0 : truePeak <= -1 ? 3 : truePeak <= 0 ? -2 : -6;
    const crestScore = crest === null ? 0 : Math.min(3, Math.max(-2, (crest - 6) / 4));
    const artifactScore = Math.max(-12, 4 - warnings * 1.2 - danger * 4 - clipping * 40);
    const score = +(loudnessScore + peakScore + crestScore + artifactScore).toFixed(2);
    results.push({ index, offsetSeconds: +offsetSeconds.toFixed(2), lufs, truePeakDb: truePeak, crestDb: crest, clippingPercent: clipping, warnings, danger, score });
  }
  results.sort((a, b) => b.score - a.score);
  return results.map((item, rank) => ({ ...item, rank: rank + 1 }));
}
