import { createAuditLog, audioChecksum } from './audit-log.mjs';
import { renderDifference } from './difference-monitor.mjs';
import { precisionSafety } from './precision-safety.mjs';
import { detectPersistentTones } from './tonal-detection.mjs';
import { audioInputArgs, audioOutputArgs } from './audio-format.mjs';
import { AlbumStore, renderAlbum, renderAlbumVideo } from './album-studio.mjs';
import { buildPlan, createMcpService, guardWorkspacePath } from './mcp-service.mjs';
import { effectSchemas } from './effect-registry.mjs';
import { mkdir, readFile, writeFile, stat, rm, rename } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { ffmpegCapabilities } from './ffmpeg-runtime.mjs';
import { runFFmpeg, renderVideo, browserPath } from './render.mjs';
import { validateProject } from '../src/store.js';
import { mixTrackGains } from '../src/audio-mix.js';
import { availableProviders } from './alignment.mjs';
import { atomicJson, ProjectStore, syncFile } from './project-store.mjs';
import { preparePackage, receivePackage, sendPackage } from './project-package.mjs';
import { processDenoise, processJoin } from './audio-filters.mjs';
import { separateTracks } from './demucs.mjs';
import { analyzeAudio, analyzeReference } from './audio-analysis.mjs';
import { masterAudio, masterFormat } from './audio-master.mjs';
import { cutShorts } from './shorts.mjs';
import { SourceStore, SOURCE_MIME_EXT, normalizeSteps } from './source-store.mjs';
import { ReferenceStore } from './reference-store.mjs';
import { analyzeSections } from './section-report.mjs';
import { analyzeVocal } from './vocal-qc.mjs';
import { compareTakeFiles } from './take-compare.mjs';
import { renderVersion, quickMetrics, adoptVersion, audioMetadata } from './source-tools.mjs';
import { storageReport, cleanStorage } from './storage.mjs';
import { createRequire } from 'node:module';
import { createTransactionJournal } from './transaction-journal.mjs';
import { checkAlbumVideo } from './delivery-qc.mjs';

const packageMetadata = createRequire(import.meta.url)('../package.json');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = path.resolve(process.env.LUMA_DATA_DIR || path.join(root, 'data')); const mediaRoot = path.join(dataRoot, 'media'); const jobsRoot = path.join(dataRoot, 'jobs'); const importsRoot = path.join(dataRoot, 'imports');
const configRoot = path.resolve(process.env.LUMA_CONFIG_DIR || path.join(root, 'machine'));
const journal = createTransactionJournal(dataRoot);
export const recoverWorkspaceTransactions = () => journal.recover();
const projectStore = new ProjectStore(dataRoot, configRoot, journal);
const sourceStore = new SourceStore(dataRoot, journal);
const referenceStore = new ReferenceStore(dataRoot);
const albumStore = new AlbumStore(dataRoot, sourceStore, journal);
const sourcesRoot = path.join(dataRoot, 'sources');
const referencesRoot = path.join(dataRoot, 'references');
const packageCache = new Map();
const modelRoot = path.join(root, 'models', 'omni-300m');
async function alignmentModelAvailable() {
  const [weights, model, tokenizer] = await Promise.all(['fp16/model.onnx.data', 'fp16/model.onnx', 'tokenizer.model']
    .map(file => stat(path.join(modelRoot, file)).catch(() => null)));
  return Boolean(weights?.isFile() && weights.size > 600000000 && model?.isFile() && tokenizer?.isFile());
}
const jobs = new Map();
const approvalRequests = {
  async get(sourceId, versionId) {
    const file = approvalFile(sourceId, versionId);
    await guardWorkspacePath(dataRoot, file);
    try { return JSON.parse(await readFile(file, 'utf8')).requestedAt; }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  },
  async set(sourceId, versionId) {
    const file = approvalFile(sourceId, versionId);
    await guardWorkspacePath(dataRoot, file);
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(file, JSON.stringify({ requestedAt: new Date().toISOString() }), { flag: 'wx', flush: true });
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
  },
  async delete(sourceId, versionId) {
    const file = approvalFile(sourceId, versionId);
    await guardWorkspacePath(dataRoot, file);
    await rm(file, { force: true });
  }
};
const audit = createAuditLog(dataRoot);
const uuid = value => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
function approvalFile(sourceId, versionId) {
  if (!uuid(sourceId) || !uuid(versionId)) throw Object.assign(new Error('Invalid approval ID.'), { status: 400 });
  return path.join(dataRoot, 'audit', 'approval-requests', sourceId, `${versionId}.json`);
}
let activeJob;
let mediaUseQueue = Promise.resolve();
function serializeMediaUse(operation) {
  const result = mediaUseQueue.catch(() => {}).then(operation);
  mediaUseQueue = result;
  return result;
}

const mcpService = createMcpService({
  dataRoot, sourceStore, projectStore, referenceStore, albumStore, approvalRequests, startAlbum: startAlbumRender,
  startAnalysis: startSourceAnalyze, startVersion: startSourceVersion, startDifference: startSourceDifference,
  findJob: readJob, describeJob: describe, reconcileJob: flagJobForReconciliation,
  processingStatus: async () => {
    const ffmpeg = await ffmpegCapabilities();
    return { busy: Boolean(activeJob), ffmpeg: ffmpeg.available, ffmpegVersion: ffmpeg.version,
      capabilities: { flac: ffmpeg.encoders.includes('flac'), albumVideo: ffmpeg.encoders.includes('libx264') && ffmpeg.filters.includes('ass') } };
  },
  adopt: (versionPath, title, id, event) => adoptVersion({ versionPath, mediaRoot, name: `${title} - master.wav`, id, journal, event }), checksum: audioChecksum,
  recoverAdoption: async args => {
    const event = await journal.committedRequest(args.requestId, 'adopt_approved_version');
    if (!event || event.sourceId !== args.sourceId || event.versionId !== args.versionId || event.inputRevision !== args.revision) return null;
    const { path: assetPath, ...item } = await media(event.assetId);
    if (!(await stat(assetPath)).isFile()) return null;
    return { ...item, url: `/api/media/${item.id}` };
  },
  log: audit
});

function json(response, status, value) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(value)); }
async function bodyJson(request) {
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > 4000000) throw new Error('Dữ liệu dự án quá lớn.'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function media(id) {
  if (!uuid(id)) throw new Error('Mã media không hợp lệ.');
  const filename = path.join(mediaRoot, id + '.json');
  if (journal.isPending(filename)) throw Object.assign(new Error('Media transaction is awaiting recovery.'), { status: 503 });
  await guardWorkspacePath(dataRoot, filename);
  await guardWorkspacePath(dataRoot, path.join(mediaRoot, id + '.bin'));
  const meta = JSON.parse(await readFile(filename, 'utf8'));
  if (meta.deleted) throw Object.assign(new Error('Media was removed.'), { status: 404 });
  return { ...meta, path: path.join(mediaRoot, id + '.bin') };
}
function describe(job) { return { id: job.id, type: job.type, state: job.state, progress: job.progress, indeterminate: job.indeterminate === true, message: job.message, result: job.result, error: job.error, reconciliationRequired: job.reconciliationRequired }; }
const lifecycleRoot = path.join(dataRoot, 'job-lifecycle');
async function writeJob(job) {
  const filename = path.join(lifecycleRoot, `${job.id}.json`);
  await guardWorkspacePath(dataRoot, filename);
  await mkdir(lifecycleRoot, { recursive: true });
  if (job.state === 'running') return atomicJson(filename, describe(job));
  const folder = path.join(jobsRoot, job.id);
  let files = [];
  if (job.state === 'done') {
    if (job.type === 'album-render') files = [`album.${job.result.extension}`, 'album-qc.json',
      ...(job.result.videoUrl ? ['album.mp4'] : []), ...(job.result.videoPreviewUrl ? ['preview.mp4'] : [])];
    if (job.type === 'export') files = ['video.mp4'];
    if (job.type === 'source-preview') files = ['original.wav', 'preview.wav'];
    if (job.type === 'source-difference') files = ['difference.wav'];
    if (job.type === 'album-transition') files = ['head.wav', 'tail.wav'];
  }
  const result = await journal.publish({ primary: filename, value: describe(job), assets: files.map(name => path.join(folder, name)),
    event: { operation: 'job-terminal', actor: 'processing-service', jobId: job.id, type: job.type, state: job.state } });
  if (result.pending) throw new Error('Terminal job transaction is awaiting recovery.');
}
async function registerJob(job) {
  if (activeJob) throw Object.assign(new Error('Another processing job is active.'), { status: 409 });
  activeJob = job.id;
  jobs.set(job.id, job);
  try { await writeJob(job); }
  catch (error) {
    jobs.delete(job.id);
    activeJob = null;
    throw Object.assign(new Error('Could not record the job before processing.'), { status: 503, cause: error });
  }
}
async function finishJob(job) {
  if (job.reconciliationRequired) {
    job.state = 'reconciliation_required';
    job.result = undefined;
  }
  try { await writeJob(job); job.terminalRecorded = true; }
  catch (error) {
    job.state = 'reconciliation_required';
    job.result = undefined;
    job.reconciliationRequired = true;
    job.message += ' · Cần đối soát nhật ký tác vụ.';
    console.error('Job lifecycle write failed:', job.id, error.code);
  } finally {
    if (activeJob === job.id) activeJob = null;
  }
}
async function flagJobForReconciliation(id) {
  const job = jobs.get(id);
  if (!job) return;
  job.reconciliationRequired = true;
  if (job.state !== 'running') {
    job.state = 'reconciliation_required';
    job.result = undefined;
    await writeJob(job);
  }
}
async function readJob(id) {
  if (!uuid(id)) return null;
  if (jobs.has(id)) {
    const job = jobs.get(id);
    if (job.reconciliationRequired) return { ...job, state: 'reconciliation_required', result: undefined };
    if (job.state !== 'running' && !job.terminalRecorded) {
      return { ...job, state: 'running', result: undefined, error: undefined, message: 'Đang ghi trạng thái cuối tác vụ.' };
    }
    return job;
  }
  const filename = path.join(lifecycleRoot, `${id}.json`);
  await guardWorkspacePath(dataRoot, filename);
  try {
    const saved = JSON.parse(await readFile(filename, 'utf8'));
    if (saved.id !== id || typeof saved.state !== 'string') throw new Error('Invalid job record.');
    if (saved.state === 'done' && ['album-render', 'album-transition', 'source-preview', 'source-difference', 'audio-tools', 'short', 'export'].includes(saved.type)) {
      const folder = path.join(jobsRoot, id);
      await guardWorkspacePath(dataRoot, folder);
      const available = await stat(folder).then(info => info.isDirectory(), error => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
      if (!available) return { ...saved, state: 'expired', result: undefined, message: 'Tệp đầu ra đã được dọn hoặc không còn trong workspace.' };
    }
    return saved.state !== 'running' ? saved : { ...saved, state: 'interrupted', result: undefined, reconciliationRequired: true,
      error: 'Processing stopped before a terminal state was recorded. Review the workspace before retrying.' };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Object.assign(new Error('Job record unavailable. Review the workspace.'), { status: 503, cause: error });
  }
}
async function radioApproval(id, job, confirm) {
  const radio = job.result.report.radio;
  const folder = path.join(jobsRoot, id);
  const approvalFile = path.join(folder, 'radio-approval.json');
  await guardWorkspacePath(dataRoot, approvalFile);
  const audio = path.join(folder, `album.${job.result.extension}`);
  if (confirm) {
    if (radio?.validation !== 'TECHNICAL_PASS') throw Object.assign(new Error('Radio QC gate failed.'), { status: 409 });
    const { albumId, revision } = job.result.report;
    if (journal.isPending(albumStore.file(albumId))) throw Object.assign(new Error('Album state is awaiting recovery.'), { status: 503 });
    const album = await albumStore.read(albumId);
    if (album.revision !== revision) throw Object.assign(new Error('Album revision changed.'), { status: 409 });
    await guardWorkspacePath(dataRoot, audio);
    const sha256 = await audioChecksum(audio);
    if (sha256 !== radio.encodedSha256) throw Object.assign(new Error('Encoded audio changed after technical QC.'), { status: 409 });
    const approval = { state: 'approved', jobId: id, albumId, revision, sha256, approvedAt: new Date().toISOString(), actor: 'local-ui' };
    await audit({ ...approval, operation: 'radio-approval-authorized' });
    if (!(await stat(approvalFile).catch(error => { if (error.code === 'ENOENT') return null; throw error; }))) {
      await journal.publish({ primary: approvalFile, value: approval, assets: [audio],
        event: { ...approval, operation: 'radio-approval' } });
    }
  }
  if (journal.isPending(approvalFile)) throw Object.assign(new Error('Radio approval is awaiting transaction recovery.'), { status: 503 });
  const approval = await readFile(approvalFile, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!approval || approval.jobId !== id || approval.state !== 'approved' || radio?.validation !== 'TECHNICAL_PASS'
      || approval.albumId !== job.result.report.albumId || approval.revision !== job.result.report.revision
      || approval.sha256 !== radio.encodedSha256) {
    throw Object.assign(new Error('Radio output requires explicit approval.'), { status: 409 });
  }
  await guardWorkspacePath(dataRoot, audio);
  if (await audioChecksum(audio) !== approval.sha256) throw Object.assign(new Error('Approved audio checksum changed.'), { status: 409 });
  return { approval, audio, finalUrl: `/api/jobs/${id}/album/final` };
}
async function deliveryApproval(id, job, kind, confirm) {
  if (!['audio', 'video'].includes(kind)) throw Object.assign(new Error('Invalid delivery type.'), { status: 400 });
  const report = job.result.report;
  if (kind === 'audio' && report.radio) return radioApproval(id, job, confirm);
  const output = report.delivery?.[kind];
  if (output?.validation !== 'TECHNICAL_PASS') throw Object.assign(new Error('Delivery QC gate failed.'), { status: 409 });
  const folder = path.join(jobsRoot, id);
  const approvalFile = path.join(folder, `${kind}-approval.json`);
  const audio = path.join(folder, kind === 'video' ? 'album.mp4' : `album.${job.result.extension}`);
  await guardWorkspacePath(dataRoot, approvalFile);
  await guardWorkspacePath(dataRoot, audio);
  const sha256 = await audioChecksum(audio);
  if (sha256 !== output.sha256) throw Object.assign(new Error('Delivery checksum changed after QC.'), { status: 409 });
  const current = await albumStore.read(report.albumId);
  const stale = current.recovered || current.revision !== report.revision;
  if (confirm && journal.isPending(albumStore.file(report.albumId))) throw Object.assign(new Error('Album state is awaiting recovery.'), { status: 503 });
  if (confirm && stale) throw Object.assign(new Error('Album revision changed.'), { status: 409 });
  let approval = await readFile(approvalFile, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (confirm && !approval) {
    approval = { state: 'approved', jobId: id, albumId: report.albumId, revision: report.revision, kind, sha256,
      approvedAt: new Date().toISOString(), actor: 'local-ui' };
    await journal.publish({ primary: approvalFile, value: approval, assets: [audio], event: { ...approval, operation: 'delivery-approval' } });
  }
  if (journal.isPending(approvalFile)) throw Object.assign(new Error('Delivery approval is awaiting transaction recovery.'), { status: 503 });
  if (!approval || approval.state !== 'approved' || approval.sha256 !== sha256 || approval.jobId !== id
    || approval.albumId !== report.albumId || approval.revision !== report.revision || approval.kind !== kind) {
    throw Object.assign(new Error('Delivery requires explicit approval.'), { status: 409 });
  }
  return { approval, audio, stale, finalUrl: `/api/jobs/${id}/album/final?kind=${kind}` };
}
function update(job, progress, message) {
  if (job.state !== 'running') return;
  if (Number.isFinite(progress)) { job.progress = Math.max(job.progress || 0, Math.min(99, progress)); job.indeterminate = false; }
  else job.indeterminate = true;
  job.message = message;
}
async function removeTemporaryMedia(sources = []) {
  for (const source of sources) if (source?.temporary && uuid(source.id)) {
    await retireMedia(source.id);
  }
}
async function retireMedia(id) {
  const filename = path.join(mediaRoot, `${id}.json`);
  await guardWorkspacePath(dataRoot, filename);
  const current = await readFile(filename, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!current || current.deleted) return;
  const outcome = await journal.publish({ primary: filename, value: { id, deleted: true },
    retire: [path.join(mediaRoot, `${id}.bin`)], event: { operation: 'media-delete', actor: 'local-service', assetId: id } });
  if (outcome.pending) throw Object.assign(new Error('Media cleanup is awaiting recovery.'), { status: 503 });
}

async function startJob(type, payload, origin) {
  if (activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoàn tất hoặc hủy tác vụ hiện tại.');
  const project = validateProject(payload.project);
  if (project.duration > 600 || project.duration < .1) throw new Error('Bản hiện tại hỗ trợ nhạc dài từ 0,1 giây đến 10 phút.');
  if (project.lines.reduce((sum, line) => sum + line.text.length, 0) > 20000) throw new Error('Lời quá dài cho một lượt xử lý.');
  const provider = payload.provider || 'auto';
  if (type === 'align') {
    const providers = availableProviders();
    if (!providers.length) throw Object.assign(new Error('ONNX đang tắt hoặc runtime không khả dụng. Cài model riêng không bật được runtime.'), { status: 503 });
    if (!(await alignmentModelAvailable())) {
      throw Object.assign(new Error('ONNX đã bật nhưng thiếu model Omni hoặc tokenizer.'), { status: 503 });
    }
    if (!providers.includes(provider)) throw new Error('Bộ xử lý được chọn không khả dụng trên máy này.');
  }
  const main = project.audioAsset ? await media(project.audioAsset) : null;
  const videoAudio = project.backgroundAudioAsset ? await media(project.backgroundAudioAsset) : null;
  const alignSource = type === 'align' ? (payload.vocalAsset ? await media(payload.vocalAsset) : main || videoAudio) : null;
  if (!main && !videoAudio && !alignSource) throw new Error('Hãy chọn file nhạc hoặc lấy âm thanh từ video nền trước.');
  const durationSource = main || videoAudio || alignSource;
  if (!durationSource.type.startsWith('audio/')) throw new Error('Track âm thanh chính phải là file âm thanh.');
  if (alignSource && !alignSource.type.startsWith('audio/')) throw new Error('Nguồn căn lời phải là file âm thanh.');
  if (project.backgroundAsset) await media(project.backgroundAsset);
  for (const slide of project.backgroundSlides || []) if (slide.asset) {
    const asset = await media(slide.asset);
    if (!asset.type.startsWith('image/')) throw new Error('Slideshow chỉ hỗ trợ file ảnh tĩnh.');
  }
  const useMain = main && !project.audioMuted;
  const useBackground = videoAudio && videoAudio.path !== main?.path && !project.backgroundMuted;
  const gains = mixTrackGains(useMain ? project.audioVolume : 0, useBackground ? project.backgroundVolume : 0);
  const audioTracks = [];
  if (useMain) audioTracks.push({ path: main.path, gain: gains.audio });
  if (useBackground) audioTracks.push({ path: videoAudio.path, gain: gains.background });
  if (type === 'export' && !audioTracks.length) throw new Error('Tất cả track âm thanh đang tắt. Bật ít nhất một track trước khi xuất video.');
  const start = type === 'export' ? Number(payload.start ?? 0) : 0;
  const end = type === 'export' ? Number(payload.end ?? project.duration) : project.duration;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > project.duration + .01) throw new Error('Khoảng xuất không hợp lệ.');
  if (type === 'export' && project.lines.some(line => line.end > project.duration + .01)) throw new Error('Có câu lời vượt thời lượng nhạc. Hãy chỉnh timing trước khi xuất video.');
  const job = { id: randomUUID(), type, state: 'running', progress: 0, message: 'Đang chuẩn bị âm thanh', controller: new AbortController() };
  const folder = path.join(jobsRoot, job.id); await mkdir(folder, { recursive: true });
  if (activeJob) { await rm(folder, { recursive: true, force: true }); throw new Error('Đang có tác vụ xử lý. Hãy chờ hoàn tất hoặc hủy tác vụ hiện tại.'); }
  await registerJob(job);
  const pcmPath = path.join(folder, 'audio.f32');
  const signal = job.controller.signal;
  (async () => {
    try {
      if (type === 'align') {
        await runFFmpeg(['-y', '-i', alignSource.path, '-vn', '-ac', '1', '-ar', '16000', '-t', '600', '-f', 'f32le', pcmPath], signal);
      } else if (audioTracks.length === 1) {
        const [track] = audioTracks;
        await runFFmpeg(['-y', '-i', track.path, '-vn', '-af', `volume=${track.gain}`, '-ac', '1', '-ar', '16000', '-t', '600', '-f', 'f32le', pcmPath], signal);
      } else {
        const filter = `${audioTracks.map((_, index) => `[${index}:a]`).join('')}amix=inputs=${audioTracks.length}:weights='${audioTracks.map(track => track.gain).join(' ')}':duration=longest:dropout_transition=0:normalize=0,aresample=16000`;
        await runFFmpeg(['-y', ...audioTracks.flatMap(track => ['-i', track.path]), '-vn', '-filter_complex', filter, '-ac', '1', '-ar', '16000', '-t', '600', '-f', 'f32le', pcmPath], signal);
      }
      const decodedDuration = (await stat(pcmPath)).size / 64000;
      if (decodedDuration < .1) throw new Error('File âm thanh quá ngắn hoặc không giải mã được.');
      if (type === 'align' && Math.abs(decodedDuration - project.duration) > 1) throw new Error('Thời lượng nguồn xử lý lệch với dự án. Hãy dùng nhạc/vocal đầy đủ, cùng thời điểm bắt đầu và độ dài.');
      if (type === 'export' && decodedDuration < project.duration - 1) throw new Error('Track âm thanh ngắn hơn thời lượng dự án. Hãy kiểm tra lại các track đang bật.');
      signal.throwIfAborted();
      if (type === 'align') {
        job.result = await new Promise((resolve, reject) => {
          const worker = new Worker(new URL('./alignment.mjs', import.meta.url), { workerData: { modelPath: path.join(modelRoot, 'fp16', 'model.onnx'), tokenizerPath: path.join(modelRoot, 'tokenizer.model'), pcmPath, lines: project.lines, provider } });
          let settled = false;
          const abort = () => { worker.terminate(); reject(new Error('Đã hủy tác vụ.')); };
          signal.addEventListener('abort', abort, { once: true });
          worker.on('message', message => {
            if (message.progress !== undefined) update(job, message.progress, message.message);
            if (message.error) { settled = true; reject(new Error(message.error)); }
            if (message.result) { settled = true; resolve(message.result); }
          });
          worker.on('error', reject); worker.on('exit', code => { signal.removeEventListener('abort', abort); if (!settled && !signal.aborted) reject(new Error(`Engine dừng trước khi có kết quả (${code}).`)); });
        });
      } else {
        job.outputPath = path.join(folder, 'video.mp4');
        job.result = await renderVideo({ project, audioTracks, pcmPath, outputPath: job.outputPath, start, end, resolution: [360, 720, 1080].includes(Number(payload.resolution)) ? Number(payload.resolution) : 720, fps: [24, 30].includes(Number(payload.fps)) ? Number(payload.fps) : 24, origin }, (progress, message) => update(job, progress, message), signal);
        await syncFile(job.outputPath);
      }
      if (signal.aborted) throw new Error('Đã hủy tác vụ.');
      job.state = 'done'; job.progress = 100; job.message = type === 'align' ? 'Đã căn xong từng từ' : 'Video MP4 đã sẵn sàng';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally {
      await finishJob(job);
      await rm(pcmPath, { force: true }).catch(() => {});
      if (job.state !== 'done' && job.outputPath) await rm(job.outputPath, { force: true }).catch(() => {});
      if (type === 'align' || job.state !== 'done') await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  })();
  return describe(job);
}

async function startAudioTool(payload) {
  const tool = String(payload.tool || '');
  if (!['vocals', 'beat', 'stems', 'denoise', 'join', 'analyze', 'master'].includes(tool)) throw new Error('Công cụ âm thanh không hợp lệ.');
  const sourceIds = tool === 'join' ? payload.sourceIds : [payload.sourceId];
  if (!Array.isArray(sourceIds) || sourceIds.length < (tool === 'join' ? 2 : 1) || sourceIds.length > (tool === 'join' ? 8 : 1) || sourceIds.some(id => !uuid(id))) throw new Error(tool === 'join' ? 'Hãy chọn từ 2 đến 8 file nhạc.' : 'File nhạc chưa được tải lên kho local.');
  const sources = await Promise.all(sourceIds.map(media));
  if (sources.some(source => !source.type.startsWith('audio/'))) throw new Error('Chỉ nhận file âm thanh.');
  const modelPath = path.join(root, 'models', 'htdemucs-onnx', 'htdemucs_fp16weights.onnx');
  if (['vocals', 'beat', 'stems'].includes(tool)) {
    if (!availableProviders().length) throw Object.assign(new Error('ONNX đang tắt hoặc runtime không khả dụng. Cài model riêng không bật được runtime.'), { status: 503 });
    const modelInfo = await stat(modelPath).catch(() => null);
    if (!modelInfo || modelInfo.size < 150 * 1024 * 1024) throw new Error('Chưa cài model tách nhạc. Chạy `npm run setup:separation-model` một lần rồi thử lại.');
    if (!['auto', 'cpu', 'dml'].includes(payload.provider || 'auto')) throw new Error('Bộ xử lý không hợp lệ.');
  }
  if (tool === 'denoise') { const strength = Number(payload.strength ?? .5); if (!Number.isFinite(strength) || strength < 0 || strength > 1) throw new Error('Mức lọc nhiễu cần nằm từ 0 đến 1.'); }
  if (tool === 'join') { const crossfade = Number(payload.crossfade ?? 0); if (!Number.isFinite(crossfade) || crossfade < 0 || crossfade > 5) throw new Error('Thời gian crossfade cần từ 0 đến 5 giây.'); }
  if (tool === 'master') {
    const truePeak = Number(payload.truePeak ?? -1.5);
    if (![-1, -1.5, -2].includes(truePeak)) throw new Error('True peak mục tiêu phải là -1, -1,5 hoặc -2 dBTP.');
    if (payload.preserveLoudness !== true) {
      const target = Number(payload.targetLufs ?? -14);
      if (![-23, -16, -14].includes(target)) throw new Error('Mức loudness mục tiêu phải là -14, -16 hoặc -23 LUFS.');
    }
  }
  const job = { id: randomUUID(), type: 'audio-tools', state: 'running', progress: 0, message: 'Đang chuẩn bị file âm thanh', controller: new AbortController() };
  const folder = path.join(jobsRoot, job.id); await mkdir(folder, { recursive: true });
  if (activeJob) { await rm(folder, { recursive: true, force: true }); throw new Error('Đang có tác vụ xử lý. Hãy chờ hoàn tất hoặc hủy tác vụ hiện tại.'); }
  await registerJob(job);
  const signal = job.controller.signal;
  (async () => {
    try {
      if (tool === 'analyze') {
        job.result = { report: await analyzeAudio({ inputPath: sources[0].path, outputDir: folder, region: payload.region, signal, progress: (value, message) => update(job, value, message) }) };
      } else if (tool === 'master') {
        const format = payload.format ?? 'wav24';
        const encoding = masterFormat(format);
        const preserveLoudness = payload.preserveLoudness === true;
        update(job, 4, 'Đang chuẩn bị chuẩn hóa âm lượng');
        const details = await masterAudio({
          inputPath: sources[0].path,
          outputPath: path.join(folder, `master.${encoding.extension}`),
          format,
          targetLufs: preserveLoudness ? null : Number(payload.targetLufs ?? -14),
          truePeak: Number(payload.truePeak ?? -1.5),
          signal,
          onProgress: (value, message) => update(job, value, message)
        });
        job.result = {
          files: [{ key: 'master', filename: `Minh-Am-master.${encoding.extension}`, mime: `audio/${encoding.extension}`, format: `${encoding.label} · ${details.sampleRate / 1000} kHz` }],
          master: details
        };
      } else if (tool === 'denoise') {
        update(job, 15, 'Đang lọc nhiễu bằng FFmpeg');
        const file = await processDenoise({ inputPath: sources[0].path, outputPath: path.join(folder, 'cleaned.wav'), strength: Number(payload.strength ?? .5), runFFmpeg, signal, onProgress: (value, message) => update(job, value, message) });
        job.result = { files: [{ ...file, key: 'cleaned' }] };
      } else if (tool === 'join') {
        update(job, 10, 'Đang ghép các file nhạc');
        const file = await processJoin({ inputPaths: sources.map(source => source.path), outputPath: path.join(folder, 'joined.wav'), crossfade: Number(payload.crossfade ?? 0), runFFmpeg, signal, onProgress: (value, message) => update(job, value, message) });
        job.result = { files: [{ ...file, key: 'joined' }] };
      } else {
        const pcmPath = path.join(folder, 'mix.f32');
        await runFFmpeg(['-y', '-i', sources[0].path, '-vn', '-ac', '2', '-ar', '44100', '-t', '600', '-f', 'f32le', pcmPath], signal);
        const duration = (await stat(pcmPath)).size / (44100 * 2 * 4);
        if (duration < .1 || duration > 600) throw new Error('File âm thanh cần dài từ 0,1 giây đến 10 phút.');
        const keepStems = tool === 'stems' ? ['drums', 'bass', 'other', 'vocals'] : tool === 'beat' ? ['drums', 'bass', 'other'] : ['vocals'];
        const rawFiles = await separateTracks({ inputPath: pcmPath, outputDir: folder, modelPath, keepStems, provider: payload.provider || 'auto', signal, progress: (value, message) => update(job, value, message) });
        if (tool === 'beat') {
          const stems = ['drums', 'bass', 'other'].map(stem => rawFiles[stem]);
          const filter = stems.map((_, index) => `[${index}:a]`).join('') + `amix=inputs=${stems.length}:normalize=0,aresample=44100,apad=whole_dur=${duration.toFixed(3)},atrim=duration=${duration.toFixed(3)}[out]`;
          await runFFmpeg(['-y', ...stems.flatMap(file => ['-f', 'f32le', '-ar', '44100', '-ac', '2', '-i', file]), '-filter_complex', filter, '-map', '[out]', '-c:a', 'pcm_s16le', '-f', 'wav', path.join(folder, 'beat.wav')], signal, { duration, progressStart: 94, progressEnd: 99, message: 'Đang hoàn tất file beat', onProgress: (value, message) => update(job, value, message) });
          job.result = { files: [{ key: 'beat', filename: 'Minh-Am-beat.wav', mime: 'audio/wav', format: 'WAV · 44.1 kHz stereo', duration }] };
        } else {
          const files = [];
          for (const stem of keepStems) {
            signal.throwIfAborted();
            const progressStart = 94 + (files.length / keepStems.length) * 5;
            const progressEnd = 94 + ((files.length + 1) / keepStems.length) * 5;
            await runFFmpeg(['-y', '-f', 'f32le', '-ar', '44100', '-ac', '2', '-i', rawFiles[stem], '-c:a', 'pcm_s16le', '-f', 'wav', path.join(folder, `${stem}.wav`)], signal, { duration, progressStart, progressEnd, message: `Đang hoàn tất WAV · ${stem}`, onProgress: (value, message) => update(job, value, message) });
            files.push({ key: stem, filename: `Minh-Am-${stem}.wav`, mime: 'audio/wav', format: 'WAV · 44.1 kHz stereo', duration });
          }
          job.result = { files };
        }
        await rm(pcmPath, { force: true });
        for (const file of Object.values(rawFiles)) await rm(file, { force: true });
      }
      if (signal.aborted) throw new Error('Đã hủy tác vụ.');
      job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = tool === 'analyze' ? 'Đã phân tích xong' : tool === 'master' ? 'Đã chuẩn hóa xong' : 'Âm thanh đã sẵn sàng';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally {
      await finishJob(job);
      if (job.state !== 'done' || tool === 'analyze') await rm(folder, { recursive: true, force: true }).catch(() => {});
      await removeTemporaryMedia(sources).catch(() => {});
    }
  })();
  return describe(job);
}

async function startShortJob(payload) {
  if (!uuid(payload.sourceId)) throw new Error('File video chưa được tải lên kho local.');
  const segments = payload.segments;
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > 2) throw new Error('Chỉ hỗ trợ 1–2 short mỗi lượt.');
  const source = await media(payload.sourceId);
  if (!['video/mp4', 'video/webm'].includes(source.type)) throw new Error('Hãy chọn file video MP4 hoặc WebM.');
  const job = { id: randomUUID(), type: 'short', state: 'running', progress: 0, message: 'Đang chuẩn bị cắt short', controller: new AbortController() };
  const folder = path.join(jobsRoot, job.id); await mkdir(folder, { recursive: true });
  if (activeJob) { await rm(folder, { recursive: true, force: true }); throw new Error('Đang có tác vụ xử lý. Hãy chờ hoàn tất hoặc hủy tác vụ hiện tại.'); }
  await registerJob(job);
  const signal = job.controller.signal;
  (async () => {
    try {
      update(job, 3, 'Đang đọc video nguồn');
      job.result = { files: await cutShorts({ inputPath: source.path, outputDir: folder, segments, runFFmpeg, signal, onProgress: (value, message) => update(job, value, message) }) };
      if (signal.aborted) throw new Error('Đã hủy tác vụ.');
      job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Đã cắt short xong';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally {
      await finishJob(job);
      if (job.state !== 'done') await rm(folder, { recursive: true, force: true }).catch(() => {});
      await removeTemporaryMedia([source]).catch(() => {});
    }
  })();
  return describe(job);
}


async function serveSourceAudio(request, response, filename, type) {
  await guardWorkspacePath(dataRoot, filename);
  return stat(filename).then(info => {
    const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const start = range ? Number(range[1]) : 0; const end = range && range[2] ? Math.min(info.size - 1, Number(range[2])) : info.size - 1;
    if (start > end || start >= info.size) { response.writeHead(416).end(); return; }
    response.writeHead(range ? 206 : 200, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}) });
    createReadStream(filename, { start, end }).pipe(response);
  });
}

async function startAlbumTransition(id, payload) {
  const album = await albumStore.read(id);
  if (album.revision !== payload.revision) throw Object.assign(new Error('Album revision conflict.'), { status: 409 });
  const draft = payload.roster === 'draft';
  const roster = draft ? (album.draftTracks ?? []).map(track => ({ ...track, id: track.versionId ?? track.takeId })) : album.tracks;
  const index = roster.findIndex(track => track.id === payload.beforeId);
  if (index < 0 || roster[index + 1]?.id !== payload.afterId) {
    throw Object.assign(new Error('Choose an adjacent pair from the same roster.'), { status: 400 });
  }
  if (activeJob) throw Object.assign(new Error('Another processing job is active.'), { status: 409 });
  const job = { id: randomUUID(), type: 'album-transition', state: 'running', progress: 0,
    message: 'Đang trích đoạn nghe', controller: new AbortController() };
  const signal = job.controller.signal;
  const folder = path.join(jobsRoot, job.id);
  const pair = roster.slice(index, index + 2);
  await registerJob(job);
  (async () => {
    try {
      await mkdir(folder, { recursive: true });
      const clips = [];
      for (const [side, track] of pair.entries()) {
        const name = side ? 'head.wav' : 'tail.wav';
        const clip = path.join(folder, name);
        let input;
        if (draft) {
          await guardWorkspacePath(dataRoot, sourceStore.sourceFile(track.sourceId));
          await guardWorkspacePath(dataRoot, sourceStore.backupFile(track.sourceId));
          const record = await sourceStore.read(track.sourceId);
          const take = record?.takes.find(item => item.id === track.takeId && !item.rejected);
          if (!take) throw new Error('Draft take unavailable.');
          const version = track.versionId ? record.versions.find(item => item.id === track.versionId && item.takeId === take.id) : null;
          if (track.versionId && !version) throw new Error('Draft version unavailable.');
          input = version ? sourceStore.versionPath(track.sourceId, version) : sourceStore.takePath(track.sourceId, take);
        } else {
          input = albumStore.audio(id, track.id);
        }
        await guardWorkspacePath(dataRoot, input);
        const measured = await quickMetrics(input, signal);
        const seconds = Math.min(24, measured.duration);
        if (!seconds || seconds <= 0) throw new Error('Audio duration unavailable.');
        await runFFmpeg(['-n', ...(side ? [] : ['-sseof', String(-seconds)]), ...audioInputArgs(input),
          '-map', '0:a:0', '-vn', '-t', String(seconds), '-ar', '48000', '-ac', '2', ...audioOutputArgs('wavFloat32'), clip], signal);
        clips.push({ trackId: track.id, sourceId: track.sourceId, assetId: track.versionId ?? track.takeId,
          title: track.title, targetLufs: track.targetLufs ?? null, lufs: measured.lufs,
          url: `/api/jobs/${job.id}/transition/${name}` });
        update(job, (side + 1) * 45, 'Đang chuẩn bị nghe chuyển bài');
      }
      signal.throwIfAborted();
      job.result = { revision: album.revision, roster: draft ? 'draft' : 'locked', clips };
      job.state = 'done'; job.progress = 100; job.message = 'Sẵn sàng nghe thử';
    } catch (error) {
      job.state = signal.aborted ? 'cancelled' : 'failed';
      job.error = error.message; job.message = job.error;
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    } finally { await finishJob(job); }
  })();
  return describe(job);
}

async function startAlbumRender(id, payload) {
  const album = await albumStore.read(id);
  if (album.revision !== payload.revision) throw Object.assign(new Error('Album revision conflict.'), { status: 409 });
  const clip = payload.videoPreview;
  if (clip !== undefined && (!clip || !Number.isFinite(clip.start) || !Number.isFinite(clip.end)
    || clip.start < 0 || clip.end - clip.start < .5 || clip.end - clip.start > 60)) {
    throw Object.assign(new Error('Chọn đoạn MP4 từ 0,5 đến 60 giây.'), { status: 400 });
  }
  const background = payload.backgroundAssetId !== undefined ? await media(payload.backgroundAssetId) : null;
  if (background && (!['image/png', 'image/jpeg', 'image/webp'].includes(background.type) || payload.video !== true && !clip)) {
    throw Object.assign(new Error('Chọn ảnh PNG, JPEG hoặc WebP cho video album.'), { status: 400 });
  }
  if (activeJob) throw Object.assign(new Error('Another processing job is active.'), { status: 409 });
  const job = { id: randomUUID(), type: 'album-render', state: 'running', progress: 0,
    message: 'Đang chuẩn bị album', controller: new AbortController() };
  await registerJob(job);
  const folder = path.join(jobsRoot, job.id);
  const workDir = path.join(folder, 'work');
  const signal = job.controller.signal;
  const format = payload.format ?? 'flac';
  const edition = payload.edition ?? 'clean';
  const extension = format === 'flac' ? 'flac' : 'wav';
  const filename = `album.${extension}`;
  (async () => {
    try {
      const report = await renderAlbum({ album, scope: albumStore, workDir, outputPath: path.join(folder, filename),
        format, edition, radio: payload.radio, signal, runFFmpeg, progress: (value, message) => update(job, value, message) });
      if (report.radio) report.radio.encodedSha256 = await audioChecksum(path.join(folder, filename));
      const layout = await audioMetadata(path.join(folder, filename), signal);
      const audioValid = report.radio ? report.radio.validation === 'TECHNICAL_PASS'
        : report.qc.frames === report.timelineFrames && layout.sampleRate === report.sampleRate && layout.channels === 2
          && Number.isFinite(report.qc.truePeakDb) && report.qc.truePeakDb <= 0;
      report.delivery = { audio: { validation: audioValid ? 'TECHNICAL_PASS' : 'TECHNICAL_BLOCK',
        sha256: report.radio?.encodedSha256 ?? await audioChecksum(path.join(folder, filename)), ...layout } };
      if (clip && clip.end > report.chapters.at(-1).end + .001) throw Object.assign(new Error('Đoạn MP4 vượt thời lượng album.'), { status: 400 });
      if (payload.video === true) {
        await renderAlbumVideo({ album, report, audioPath: path.join(folder, filename), workDir,
          outputPath: path.join(folder, 'album.mp4'), backgroundPath: background?.path, signal, runFFmpeg, progress: (value, message) => update(job, value, message) });
        const videoPath = path.join(folder, 'album.mp4');
        const qc = await checkAlbumVideo(videoPath, report.chapters.at(-1).end, report.sampleRate, signal);
        report.delivery.video = { ...qc, sha256: await audioChecksum(videoPath) };
        if (!audioValid && qc.validation === 'TECHNICAL_PASS') {
          report.delivery.video.validation = 'TECHNICAL_BLOCK';
          report.delivery.video.reason = 'The source album audio did not pass delivery QC.';
        }
      }
      if (clip) {
        const previewDir = path.join(workDir, 'preview');
        await mkdir(previewDir);
        await renderAlbumVideo({ album, report, audioPath: path.join(folder, filename), workDir: previewDir,
          outputPath: path.join(folder, 'preview.mp4'), backgroundPath: background?.path, region: clip,
          signal, runFFmpeg, progress: (value, message) => update(job, value, message) });
        report.videoPreview = { start: clip.start, end: clip.end };
      }
      for (const name of [filename, ...(payload.video === true ? ['album.mp4'] : []), ...(clip ? ['preview.mp4'] : [])]) {
        await syncFile(path.join(folder, name));
      }
      await atomicJson(path.join(folder, 'album-qc.json'), report);
      signal.throwIfAborted();
      job.result = { report, audioUrl: `/api/jobs/${job.id}/album/audio`, reportUrl: `/api/jobs/${job.id}/album/qc`, extension,
        ...(payload.video === true ? { videoUrl: `/api/jobs/${job.id}/album/video` } : {}),
        ...(clip ? { videoPreviewUrl: `/api/jobs/${job.id}/album/preview` } : {}) };
      job.state = 'done'; job.progress = 100; job.message = 'Album đã sẵn sàng';
    } catch (error) {
      job.state = signal.aborted ? 'cancelled' : 'failed';
      job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message;
      job.message = job.error;
    } finally {
      await rm(job.state === 'done' ? workDir : folder, { recursive: true, force: true }).catch(() => {});
      if (background?.temporary) await removeTemporaryMedia([background]).catch(() => {});
      await finishJob(job);
    }
  })();
  return describe(job);
}

async function startSourceDifference(sourceId, payload) {
  const record = await sourceStore.read(sourceId);
  if (!record || record.revision !== payload.revision) throw Object.assign(new Error('Source revision conflict.'), { status: 409 });
  const version = record.versions.find(item => item.id === payload.versionId);
  const take = record.takes.find(item => item.id === version?.takeId);
  if (!take) throw Object.assign(new Error('Version unavailable.'), { status: 404 });
  if (activeJob) throw Object.assign(new Error('Another job is active.'), { status: 409 });
  const job = { id: randomUUID(), type: 'source-difference', state: 'running', progress: 0,
    message: 'Đang kiểm tra độ lệch mẫu', controller: new AbortController() };
  const folder = path.join(jobsRoot, job.id);
  const workDir = path.join(folder, 'work');
  const signal = job.controller.signal;
  await registerJob(job);
  (async () => {
    try {
      await mkdir(workDir, { recursive: true });
      const source = sourceStore.takePath(sourceId, take);
      const processed = sourceStore.versionPath(sourceId, version);
      const formats = await Promise.all([source, processed].map(file => audioMetadata(file, signal)));
      const { sampleRate, channels } = formats[0];
      if (sampleRate !== formats[1].sampleRate || channels !== formats[1].channels) throw new Error('PCM formats differ.');
      const report = await renderDifference({ source, processed, sampleRate, channels, workDir,
        outputPath: path.join(folder, 'difference.wav'), signal, runFFmpeg });
      signal.throwIfAborted();
      job.result = { report, versionId: version.id, audioUrl: `/api/jobs/${job.id}/difference.wav` };
      job.state = 'done'; job.progress = 100; job.message = 'Đã tạo tín hiệu sai biệt';
    } catch (error) {
      job.state = signal.aborted ? 'cancelled' : 'failed';
      job.error = error.message; job.message = job.error;
    } finally {
      await rm(job.state === 'done' ? workDir : folder, { recursive: true, force: true }).catch(() => {});
      await finishJob(job);
    }
  })();
  return describe(job);
}

async function startSourceAnalyze(sourceId, payload) {
  const record = await sourceStore.read(sourceId); if (!record) throw Object.assign(new Error('Không tìm thấy Nguồn nhạc.'), { status: 404 });
  if (payload.revision !== undefined && record.revision !== payload.revision) throw Object.assign(new Error('Source revision conflict.'), { status: 409 });
  const targetType = payload.targetType === 'version' ? 'version' : payload.targetType === 'take' ? 'take' : null;
  if (!targetType || !uuid(payload.targetId)) throw new Error('Đối tượng cần đo không hợp lệ.');
  const target = targetType === 'take' ? record.takes.find(item => item.id === payload.targetId) : record.versions.find(item => item.id === payload.targetId);
  if (!target) throw new Error('Không tìm thấy take/version cần đo.');
  const inputPath = targetType === 'take' ? sourceStore.takePath(sourceId, target) : sourceStore.versionPath(sourceId, target);
  if (activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ hiện tại.');
  const job = { id: randomUUID(), type: 'source-analyze', state: 'running', progress: 0, message: 'Đang chuẩn bị đo chất lượng', controller: new AbortController() };
  await registerJob(job); const signal = job.controller.signal; const workDir = sourceStore.tmpPath(sourceId, job.id);
  (async () => {
    try {
      await mkdir(workDir, { recursive: true });
      const report = await analyzeAudio({ inputPath, outputDir: workDir, region: payload.region, signal, progress: (value, message) => update(job, value, message) });
      if (payload.tonal === true && payload.region === undefined) {
        report.tonal = await detectPersistentTones(inputPath, signal);
      }
      signal.throwIfAborted();
      if (payload.region !== undefined) {
        job.result = { report };
      } else {
        const added = await sourceStore.addReport(sourceId, report, targetType, target.id, payload.revision);
        job.result = { reportId: added.reportId, summary: added.summary, metrics: report.metrics };
      }
      job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Đã đo xong chất lượng';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally { await finishJob(job); await rm(workDir, { recursive: true, force: true }).catch(() => {}); }
  })();
  return describe(job);
}

async function startSourceVersion(sourceId, payload) {
  const record = await sourceStore.read(sourceId); if (!record) throw Object.assign(new Error('Không tìm thấy Nguồn nhạc.'), { status: 404 });
  const take = record.takes.find(item => item.id === payload.takeId); if (!take) throw new Error('Không tìm thấy take gốc.');
  const base = payload.baseVersionId ? record.versions.find(item => item.id === payload.baseVersionId) : null;
  if (payload.baseVersionId && (!base || base.takeId !== take.id)) throw new Error('Version nền không thuộc take này.');
  if (payload.revision !== undefined && record.revision !== payload.revision) {
    throw Object.assign(new Error('Source revision conflict.'), { status: 409 });
  }
  let steps;
  if (payload.steps !== undefined) {
    steps = normalizeSteps(payload.steps);
  } else {
    const step = normalizeSteps([payload.step])[0];
    const previous = normalizeSteps([...(base?.steps || []), step]);
    const loudnormIndex = previous.findIndex(item => item.type === 'loudnorm');
    if (['matchEq', 'deharsh'].includes(step.type) && loudnormIndex !== -1) {
      previous.pop();
      previous.splice(loudnormIndex, 0, step);
    }
    steps = previous;
  }
  const referenceProfiles = new Map();
  for (const item of steps) if (item.enabled && item.type === 'matchEq') { const profile = await referenceStore.read(item.profileId); if (!profile) throw new Error('Reference profile của Match EQ không còn tồn tại.'); referenceProfiles.set(item.profileId, profile); }
  if (activeJob) throw Object.assign(new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ hiện tại.'), { status: 409 });
  const preview = payload.preview !== undefined;
  const region = payload.preview;
  if (preview && (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end)
    || region.start < 0 || region.end - region.start < .2 || region.end - region.start > 60)) {
    throw Object.assign(new Error('Preview requires a region between 0.2 and 60 seconds.'), { status: 400 });
  }
  const job = { id: randomUUID(), type: preview ? 'source-preview' : 'source-version', state: 'running', progress: 0, message: 'Đang chuẩn bị render version', controller: new AbortController() };
  const folder = path.join(jobsRoot, job.id);
  const workDir = preview ? path.join(folder, 'work') : sourceStore.tmpPath(sourceId, job.id);
  await registerJob(job);
  const signal = job.controller.signal;
  let allocation;
  let completed = false;
  (async () => {
    try {
      let takePath = sourceStore.takePath(sourceId, take);
      let originalMetrics;
      if (preview) {
        await mkdir(workDir, { recursive: true });
        const original = path.join(folder, 'original.wav');
        await runFFmpeg(['-n', '-ss', String(region.start), ...audioInputArgs(takePath), '-t', String(region.end - region.start),
          '-map', '0:a:0', '-vn', ...audioOutputArgs('wavFloat32'), original], signal);
        originalMetrics = await quickMetrics(original, signal);
        if (originalMetrics.duration === null || Math.abs(originalMetrics.duration - (region.end - region.start)) > .02) {
          throw Object.assign(new Error('Vùng nghe thử vượt thời lượng nguồn.'), { status: 400 });
        }
        takePath = original;
        allocation = { path: path.join(folder, 'preview.wav') };
      } else {
        allocation = await sourceStore.allocateVersion(sourceId);
      }
      const renderSteps = preview ? steps.map(step => {
        if (!step.region) return step;
        const start = Math.max(0, step.region.start - region.start);
        const end = Math.min(region.end - region.start, step.region.end - region.start);
        if (end - start < .04) return { ...step, enabled: false };
        return { ...step, region: { start, end } };
      }) : steps;
      const stagedVersion = preview ? allocation.path : path.join(workDir, 'staged-version.wav');
      await renderVersion({ takePath, steps: renderSteps, outputPath: stagedVersion, workDir, referenceProfiles, runFFmpeg, signal, onProgress: (value, message) => update(job, value * .9, message) });
      const metrics = await quickMetrics(stagedVersion, signal);
      signal.throwIfAborted();
      if (preview) {
        const before = originalMetrics;
        await syncFile(allocation.path);
        await syncFile(path.join(folder, 'original.wav'));
        signal.throwIfAborted();
        job.result = {
          before, after: metrics, region,
          originalUrl: `/api/jobs/${job.id}/source-preview/original`,
          previewUrl: `/api/jobs/${job.id}/source-preview/processed`
        };
        job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Preview sẵn sàng';
        completed = true;
        return;
      }
      const label = steps.filter(item => item.enabled).map(item => {
        const percent = Math.round(item.strength * 100);
        if (item.type === 'deharsh') return item.mode === 'whistle' ? `Giảm rít ${item.frequency} Hz · ${percent}%` : `Giảm gắt ${percent}%`;
        if (item.type === 'denoise') return `Lọc nhiễu ${percent}%`;
        if (item.type === 'matchEq') return `Match EQ ${percent}%`;
        if (item.type === 'loudnorm') return `Master ${item.targetLufs} LUFS / TP ${item.truePeak}`;
        return item.type;
      }).join(' + ').slice(0, 180) || 'Bypass';
      const provenance = {
        sourceSha256: await audioChecksum(takePath), outputSha256: await audioChecksum(stagedVersion),
        engine: (await ffmpegCapabilities()).version, inputRevision: record.revision, jobId: job.id
      };
      await syncFile(stagedVersion);
      signal.throwIfAborted();
      const updated = await sourceStore.addVersion(sourceId, { provenance, id: allocation.versionId, takeId: take.id, label, steps, metrics, file: allocation.relativeFile, createdAt: new Date().toISOString() }, payload.revision, {
        rollback: [stagedVersion], stage: async () => {
          await guardWorkspacePath(dataRoot, allocation.path);
          await mkdir(path.dirname(allocation.path), { recursive: true });
          await rename(stagedVersion, allocation.path);
        }
      });
      completed = true;
      await audit({ actor: 'processing-service', operation: 'render-version', sourceId, takeId: take.id,
        versionId: allocation.versionId, steps, metrics, result: 'done', ...provenance })
        .catch(error => {
          job.reconciliationRequired = true;
          console.error('Audit write failed for committed version:', job.id, error.code);
        });
      job.result = { version: updated.versions.find(item => item.id === allocation.versionId),
        ...(updated.backupPending ? { backupPending: true } : {}) };
      job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Version đã sẵn sàng'; completed = true;
    } catch (error) {
      if (error.preserveAssets) { completed = true; job.reconciliationRequired = true; }
      job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error;
    }
    finally {
      await finishJob(job);
      if (!completed && preview) await rm(folder, { recursive: true, force: true }).catch(() => {});
      if (!completed && !preview && allocation) await rm(allocation.path, { force: true }).catch(() => {});
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  })();
  return describe(job);
}

async function uploadSourceTake(request, response, sourceId) {
  const type = String(request.headers['content-type'] || '').split(';')[0].toLowerCase();
  const ext = SOURCE_MIME_EXT[type]; if (!ext) throw new Error('Chỉ nhận file âm thanh MP3, WAV, M4A, FLAC, OGG, AAC hoặc WebM.');
  const allocation = await sourceStore.allocateTake(sourceId, ext);
  await mkdir(path.dirname(allocation.path), { recursive: true });
  const temporary = `${allocation.path}.part`; let size = 0; let committed = false;
  const limiter = new Transform({ transform(chunk, encoding, callback) { size += chunk.length; if (size > 512 * 1024 * 1024) callback(new Error('File vượt giới hạn 512 MB.')); else callback(null, chunk); } });
  try {
    await pipeline(request, limiter, createWriteStream(temporary));
    if (!size) throw new Error('File rỗng.');
    await syncFile(temporary);
    const name = decodeURIComponent(String(request.headers['x-file-name'] || 'take' + ext)).slice(0, 200);
    const durationValue = Number(request.headers['x-audio-duration']); const duration = Number.isFinite(durationValue) && durationValue > 0 ? durationValue : null;
    const take = { id: allocation.takeId, name, file: allocation.relativeFile, type, size, duration, sha256: await audioChecksum(temporary),
      lufs: null, truePeakDb: null, rejected: false, addedAt: new Date().toISOString() };
    const updated = await sourceStore.addTake(sourceId, take, { rollback: [temporary], stage: () => rename(temporary, allocation.path) });
    committed = true;
    const saved = updated.takes.find(item => item.id === take.id);
    json(response, 201, updated.backupPending ? { ...saved, backupPending: true } : saved);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    if (!committed && !error.preserveAssets) await rm(allocation.path, { force: true }).catch(() => {});
    throw error;
  }
}

async function startReferenceJob(payload) {
  const name = String(payload.name || '').trim(); if (!name) throw new Error('Hãy đặt tên reference profile.');
  const mediaIds = payload.mediaIds;
  if (!Array.isArray(mediaIds) || mediaIds.length < 1 || mediaIds.length > 3 || mediaIds.some(id => !uuid(id))) throw new Error('Cần 1–3 file reference.');
  const sources = await Promise.all(mediaIds.map(media));
  if (sources.some(source => !source.type.startsWith('audio/'))) throw new Error('Reference chỉ nhận file âm thanh.');
  if (activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ hiện tại.');
  const job = { id: randomUUID(), type: 'reference-analyze', state: 'running', progress: 0, message: 'Đang chuẩn bị reference profile', controller: new AbortController() };
  const workDir = path.join(referencesRoot, 'tmp', job.id); await registerJob(job); const signal = job.controller.signal;
  (async () => {
    try {
      await mkdir(workDir, { recursive: true });
      const profile = await analyzeReference({ inputPaths: sources.map(source => source.path), outputDir: workDir, signal, progress: (value, message) => update(job, value, message) });
      const saved = await referenceStore.create({ ...profile, name: name.slice(0, 120), sources: profile.sources.map((item, index) => ({ name: sources[index]?.name || item.name })) });
      job.result = { profile: saved }; job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Reference profile đã sẵn sàng';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally { await finishJob(job); await rm(workDir, { recursive: true, force: true }).catch(() => {}); await removeTemporaryMedia(sources).catch(() => {}); }
  })();
  return describe(job);
}

async function startReferenceCompare(profileId, payload) {
  const profile = await referenceStore.read(profileId); if (!profile) throw Object.assign(new Error('Không tìm thấy reference profile.'), { status: 404 });
  const source = await sourceStore.read(payload.sourceId); if (!source) throw Object.assign(new Error('Không tìm thấy Nguồn nhạc.'), { status: 404 });
  const targetType = payload.targetType === 'version' ? 'version' : 'take'; const target = targetType === 'take' ? source.takes.find(item => item.id === payload.targetId) : source.versions.find(item => item.id === payload.targetId);
  if (!target) throw new Error('Không tìm thấy take/version để so sánh.');
  if (activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ hiện tại.');
  const inputPath = targetType === 'take' ? sourceStore.takePath(payload.sourceId, target) : sourceStore.versionPath(payload.sourceId, target);
  const job = { id: randomUUID(), type: 'reference-compare', state: 'running', progress: 0, message: 'Đang phân tích dải tần target', controller: new AbortController() };
  const workDir = path.join(referencesRoot, 'tmp', job.id); await registerJob(job); const signal = job.controller.signal;
  (async () => {
    try {
      const targetProfile = await analyzeReference({ inputPaths: [inputPath], outputDir: workDir, signal, progress: (value, message) => update(job, value, message) });
      const bands = profile.bands.map((band, index) => { const targetBand = targetProfile.bands[index] || { db: null }; return { center: band.center, refDb: band.db, targetDb: targetBand.db, delta: Number.isFinite(targetBand.db) && Number.isFinite(band.db) ? +(targetBand.db - band.db).toFixed(2) : null }; });
      const metric = key => Number.isFinite(profile[key]) && Number.isFinite(targetProfile[key]) ? +(targetProfile[key] - profile[key]).toFixed(2) : null;
      job.result = { profile: { id: profile.id, name: profile.name }, target: { type: targetType, id: target.id, name: target.name || target.label || 'target' }, bands, metrics: { lufs: metric('lufs'), lra: metric('lra'), truePeakDb: metric('truePeakDb'), crestDb: metric('crestDb'), stereoCorrelation: metric('stereoCorrelation') }, targetMetrics: { lufs: targetProfile.lufs, truePeakDb: targetProfile.truePeakDb, crestDb: targetProfile.crestDb, stereoCorrelation: targetProfile.stereoCorrelation }, profileMetrics: { lufs: profile.lufs, truePeakDb: profile.truePeakDb, crestDb: profile.crestDb, stereoCorrelation: profile.stereoCorrelation } };
      job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Đã so sánh reference';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally { await finishJob(job); await rm(workDir, { recursive: true, force: true }).catch(() => {}); }
  })();
  return describe(job);
}

async function startSourceSection(sourceId, payload) {
  const source = await sourceStore.read(sourceId); if (!source) throw Object.assign(new Error('Không tìm thấy Nguồn nhạc.'), { status: 404 });
  const targetType = payload.targetType === 'version' ? 'version' : 'take'; const target = targetType === 'take' ? source.takes.find(item => item.id === payload.targetId) : source.versions.find(item => item.id === payload.targetId);
  if (!target) throw new Error('Không tìm thấy take/version cần phân tích section.');
  if (activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ hiện tại.');
  const inputPath = targetType === 'take' ? sourceStore.takePath(sourceId, target) : sourceStore.versionPath(sourceId, target);
  const job = { id: randomUUID(), type: 'source-section', state: 'running', progress: 0, message: 'Đang đọc năng lượng theo section', controller: new AbortController() };
  const workDir = sourceStore.tmpPath(sourceId, job.id); await registerJob(job); const signal = job.controller.signal;
  (async () => {
    try {
      await mkdir(workDir, { recursive: true }); const result = await analyzeSections({ inputPath, tempPath: path.join(workDir, 'section.f32'), runFFmpeg, signal, onProgress: (value, message) => update(job, value, message) });
      job.result = { ...result, target: { type: targetType, id: target.id, name: target.name || target.label || 'target' } }; job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Đã phân tích section';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally { await finishJob(job); await rm(workDir, { recursive: true, force: true }).catch(() => {}); }
  })();
  return describe(job);
}

async function startSourceVocalQc(sourceId, payload) {
  if (!availableProviders().length) throw Object.assign(new Error('ONNX đang tắt hoặc runtime không khả dụng. Cài model riêng không bật được runtime.'), { status: 503 });
  const source = await sourceStore.read(sourceId); if (!source) throw Object.assign(new Error('Không tìm thấy Nguồn nhạc.'), { status: 404 });
  const targetType = payload.targetType === 'version' ? 'version' : 'take'; const target = targetType === 'take' ? source.takes.find(item => item.id === payload.targetId) : source.versions.find(item => item.id === payload.targetId);
  if (!target) throw new Error('Không tìm thấy take/version để QC vocal.');
  const modelPath = path.join(root, 'models', 'htdemucs-onnx', 'htdemucs_fp16weights.onnx');
  const modelInfo = await stat(modelPath).catch(() => null);
  if (!modelInfo || modelInfo.size < 150 * 1024 * 1024) throw new Error('Chưa cài model tách nhạc. Chạy `npm run setup:separation-model` rồi thử lại.');
  if (activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ hiện tại.');
  const inputPath = targetType === 'take' ? sourceStore.takePath(sourceId, target) : sourceStore.versionPath(sourceId, target);
  const job = { id: randomUUID(), type: 'source-vocal-qc', state: 'running', progress: 0, message: 'Đang chuẩn bị QC vocal', controller: new AbortController() };
  const workDir = sourceStore.tmpPath(sourceId, job.id); await registerJob(job); const signal = job.controller.signal;
  (async () => {
    try {
      await mkdir(workDir, { recursive: true }); const mixPath = path.join(workDir, 'mix.f32');
      await runFFmpeg(['-y', '-i', inputPath, '-vn', '-ac', '2', '-ar', '44100', '-t', '600', '-f', 'f32le', mixPath], signal);
      const duration = (await stat(mixPath)).size / (44100 * 2 * 4); if (duration < .1 || duration > 600) throw new Error('File cần dài từ 0,1 giây đến 10 phút.');
      update(job, 18, 'Đang tách vocal bằng Demucs');
      const raw = await separateTracks({ inputPath: mixPath, outputDir: workDir, modelPath, keepStems: ['vocals'], provider: payload.provider || 'auto', signal, progress: (value, message) => update(job, 18 + (value || 0) * .55, message || 'Đang tách vocal') });
      if (!raw.vocals) throw new Error('Demucs không trả về vocal stem.');
      update(job, 78, 'Đang phân tích sibilance và cao độ');
      const analysis = await analyzeVocal({ inputPath: raw.vocals, signal });
      job.result = { ...analysis, target: { type: targetType, id: target.id, name: target.name || target.label || 'target' } };
      job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Đã QC vocal';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally { await finishJob(job); await rm(workDir, { recursive: true, force: true }).catch(() => {}); }
  })();
  return describe(job);
}

async function startTakeCompare(sourceId) {
  const source = await sourceStore.read(sourceId); if (!source) throw Object.assign(new Error('Không tìm thấy Nguồn nhạc.'), { status: 404 });
  if (source.takes.length < 2) throw new Error('Cần ít nhất 2 take để xếp hạng.');
  if (source.takes.length > 8) throw new Error('Chỉ so sánh tối đa 8 take.');
  if (activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ hiện tại.');
  const job = { id: randomUUID(), type: 'source-compare-takes', state: 'running', progress: 0, message: 'Đang chuẩn bị so sánh take', controller: new AbortController() };
  const workDir = sourceStore.tmpPath(sourceId, job.id); await registerJob(job); const signal = job.controller.signal;
  (async () => {
    try {
      await mkdir(workDir, { recursive: true });
      const metrics = [];
      for (const [index, take] of source.takes.entries()) {
        const report = [...source.reports].reverse().find(item => item.targetType === 'take' && item.targetId === take.id);
        let lufs = Number.isFinite(take.lufs) ? take.lufs : null; let truePeakDb = Number.isFinite(take.truePeakDb) ? take.truePeakDb : null; let crestDb = report?.summary?.crestDb ?? null;
        if (lufs === null || truePeakDb === null || crestDb === null) {
          update(job, 4 + index / source.takes.length * 8, `Đang đo nhanh take ${index + 1}/${source.takes.length}`);
          const quick = await quickMetrics(sourceStore.takePath(sourceId, take), signal); lufs ??= quick.lufs; truePeakDb ??= quick.truePeakDb; crestDb ??= quick.crestDb;
        }
        metrics.push({ lufs, truePeakDb, crestDb, clippingPercent: report?.summary?.clippingPercent ?? 0, warnings: report?.summary?.warnings ?? 0, danger: report?.summary?.danger ?? 0 });
      }
      const results = await compareTakeFiles({ paths: source.takes.map(take => sourceStore.takePath(sourceId, take)), metrics, runFFmpeg, workDir, signal, onProgress: (value, message) => update(job, value, message) });
      job.result = { referenceTakeId: source.takes[0].id, takes: results.map(item => ({ ...item, id: source.takes[item.index].id, name: source.takes[item.index].name, rejected: source.takes[item.index].rejected })) };
      job.state = 'done'; job.progress = 100; job.indeterminate = false; job.message = 'Đã xếp hạng take';
    } catch (error) { job.state = signal.aborted ? 'cancelled' : 'failed'; job.error = signal.aborted ? 'Đã hủy tác vụ.' : error.message; job.message = job.error; }
    finally { await finishJob(job); await rm(workDir, { recursive: true, force: true }).catch(() => {}); }
  })();
  return describe(job);
}

export async function handleApi(request, response, url) {
  if (!url.pathname.startsWith('/api/')) return false;
  const origin = `http://${request.headers.host}`;
  if (!/^127\.0\.0\.1:\d+$/.test(request.headers.host || '') && !/^localhost:\d+$/.test(request.headers.host || '')) { json(response, 403, { error: 'Chỉ cho phép truy cập local.' }); return true; }
  if (request.method !== 'GET' && request.headers.origin && request.headers.origin !== origin) { json(response, 403, { error: 'Origin không hợp lệ.' }); return true; }
  try {
    if (request.method === 'POST' && url.pathname === '/api/mcp') {
      const { status, output } = await mcpService(request.headers.authorization, await bodyJson(request));
      json(response, status, output);
      return true;
    }
    await mkdir(mediaRoot, { recursive: true });
    if (request.method === 'GET' && url.pathname === '/api/health') {
      let browser = false; let separationModel = false;
      try { separationModel = (await stat(path.join(root, 'models', 'htdemucs-onnx', 'htdemucs_fp16weights.onnx'))).size > 150 * 1024 * 1024; } catch {}
      try { await browserPath(); browser = true; } catch {}
      const settings = await projectStore.settings();
      const providers = availableProviders();
      json(response, 200, { ok: true, version: packageMetadata.version, projectStorage: true,
        model: providers.length > 0 && await alignmentModelAvailable(), separationModel: separationModel && providers.length > 0,
        optionalOnnx: providers.length ? 'NOT_VERIFIED' : process.env.LUMA_ENABLE_ONNX === '1' ? 'UNAVAILABLE' : 'DISABLED',
        browser, ffmpeg: (await ffmpegCapabilities()).available,
        engine: 'Omni CTC 300M v2', providers, defaultProvider: providers.includes(settings.computeProvider) ? settings.computeProvider : 'auto',
        activeJob: activeJob ? describe(jobs.get(activeJob)) : null });
    } else if (request.method === 'GET' && url.pathname === '/api/albums') {
      json(response, 200, { albums: await albumStore.list() });
    } else if (request.method === 'POST' && url.pathname === '/api/albums') {
      json(response, 201, await albumStore.create(await bodyJson(request)));
    } else if (request.method === 'PATCH' && /^\/api\/albums\/[a-f0-9-]+$/.test(url.pathname)) {
      json(response, 200, await albumStore.update(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'POST' && /^\/api\/albums\/[a-f0-9-]+\/restore$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      const { revision } = await bodyJson(request);
      if (!Number.isSafeInteger(revision)) throw Object.assign(new Error('Invalid album recovery revision.'), { status: 400 });
      json(response, 200, await albumStore.restore(id, revision));
    } else if (request.method === 'GET' && /^\/api\/albums\/[a-f0-9-]+\/tracks\/[a-f0-9-]+\/audio$/.test(url.pathname)) {
      const [, , , id, , trackId] = url.pathname.split('/');
      const album = await albumStore.read(id);
      if (!album.tracks.some(track => track.id === trackId)) throw Object.assign(new Error('Locked track not found.'), { status: 404 });
      const filename = albumStore.audio(id, trackId);
      await guardWorkspacePath(dataRoot, filename);
      await serveSourceAudio(request, response, filename, 'audio/wav'); return true;
    } else if (request.method === 'POST' && /^\/api\/albums\/[a-f0-9-]+\/draft$/.test(url.pathname)) {
      json(response, 200, await albumStore.updateDraft(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'POST' && /^\/api\/albums\/[a-f0-9-]+\/lock$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      const { sourceId, versionId, revision, sourceRevision, ...changes } = await bodyJson(request);
      if (![id, sourceId, versionId].every(uuid) || !Number.isInteger(revision) || !Number.isInteger(sourceRevision)) {
        throw Object.assign(new Error('Invalid album lock request.'), { status: 400 });
      }
      const trackId = randomUUID();
      const event = { actor: 'local-ui', operation: 'album-lock', albumId: id, sourceId, versionId, revision, sourceRevision, trackId };
      await audit({ ...event, stage: 'intent' });
      const album = await albumStore.lock(id, { sourceId, versionId, revision, sourceRevision, ...changes }, trackId);
      const recorded = await audit({ ...event, stage: 'committed', outputRevision: album.revision }).then(() => true, () => false);
      json(response, 201, recorded ? album : { ...album, reconciliationRequired: true });
    } else if (request.method === 'POST' && /^\/api\/albums\/[a-f0-9-]+\/transition$/.test(url.pathname)) {
      json(response, 202, await startAlbumTransition(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'POST' && /^\/api\/albums\/[a-f0-9-]+\/listening-note$/.test(url.pathname)) {
      json(response, 200, await albumStore.transitionNote(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'GET' && /^\/api\/albums\/[a-f0-9-]+\/listening-history$/.test(url.pathname)) {
      json(response, 200, await albumStore.listeningHistory(url.pathname.split('/')[3]));
    } else if (request.method === 'GET' && /^\/api\/albums\/[a-f0-9-]+\/quality-profile$/.test(url.pathname)) {
      json(response, 200, await albumStore.qualityProfile(url.pathname.split('/')[3]));
    } else if (request.method === 'POST' && /^\/api\/albums\/[a-f0-9-]+\/render$/.test(url.pathname)) {
      json(response, 202, await startAlbumRender(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'POST' && url.pathname === '/api/effects/precision-safety') {
      const { steps, sampleRate } = await bodyJson(request);
      const precision = normalizeSteps(steps).filter(step => step.enabled && step.type === 'precisionTonalRepair');
      json(response, 200, { effects: precision.map(step => ({ step, safety: precisionSafety(step, sampleRate) })) });
    } else if (request.method === 'GET' && url.pathname === '/api/effects') {
      json(response, 200, { effects: effectSchemas(), ffmpeg: await ffmpegCapabilities() });
    } else if (request.method === 'GET' && url.pathname === '/api/reference-profiles') {
      json(response, 200, await referenceStore.list());
    } else if (request.method === 'POST' && url.pathname === '/api/reference-profiles') {
      const value = await bodyJson(request);
      try { json(response, 202, await startReferenceJob(value)); }
      catch (error) { for (const id of Array.isArray(value.mediaIds) ? value.mediaIds : []) if (uuid(id)) await media(id).then(source => removeTemporaryMedia([source])).catch(() => {}); throw error; }
    } else if (request.method === 'GET' && /^\/api\/reference-profiles\/[a-f0-9-]+$/.test(url.pathname)) {
      const profile = await referenceStore.read(url.pathname.split('/')[3]); if (!profile) throw Object.assign(new Error('Không tìm thấy reference profile.'), { status: 404 }); json(response, 200, profile);
    } else if (request.method === 'DELETE' && /^\/api\/reference-profiles\/[a-f0-9-]+$/.test(url.pathname)) {
      json(response, 200, await referenceStore.delete(url.pathname.split('/')[3]));
    } else if (request.method === 'POST' && /^\/api\/reference-profiles\/[a-f0-9-]+\/compare$/.test(url.pathname)) {
      json(response, 202, await startReferenceCompare(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'GET' && url.pathname === '/api/sources') {
      json(response, 200, await sourceStore.list());
    } else if (request.method === 'POST' && url.pathname === '/api/sources') {
      json(response, 201, await sourceStore.create(await bodyJson(request)));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/restore$/.test(url.pathname)) {
      const value = await bodyJson(request);
      json(response, 200, await sourceStore.restore(url.pathname.split('/')[3], value.expectedRevision));
    } else if (request.method === 'GET' && /^\/api\/sources\/[a-f0-9-]+$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3]; const record = await sourceStore.read(id);
      if (!record) throw Object.assign(new Error('Không tìm thấy Nguồn nhạc.'), { status: 404 });
      const summary = await sourceStore.summary(id);
      const pending = await Promise.all(record.versions.map(async version =>
        version.id !== record.approvedVersionId && await approvalRequests.get(id, version.id) ? version.id : null));
      json(response, 200, { ...record, ...summary, pendingVersionApprovals: pending.filter(Boolean) });
    } else if (request.method === 'PUT' && /^\/api\/sources\/[a-f0-9-]+$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3]; const value = await bodyJson(request);
      json(response, 200, await sourceStore.save(id, value.patch || value, value.expectedRevision));
    } else if (request.method === 'DELETE' && /^\/api\/sources\/[a-f0-9-]+$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3]; const value = await bodyJson(request);
      json(response, 200, await sourceStore.delete(id, value.expectedRevision));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/takes$/.test(url.pathname)) {
      await uploadSourceTake(request, response, url.pathname.split('/')[3]); return true;
    } else if (request.method === 'GET' && /^\/api\/sources\/[a-f0-9-]+\/takes\/[a-f0-9-]+\/audio$/.test(url.pathname)) {
      const parts = url.pathname.split('/'); const record = await sourceStore.read(parts[3]);
      const take = record?.takes.find(item => item.id === parts[5]); if (!take) throw Object.assign(new Error('Không tìm thấy take.'), { status: 404 });
      await serveSourceAudio(request, response, sourceStore.takePath(parts[3], take), take.type); return true;
    } else if (request.method === 'PATCH' && /^\/api\/sources\/[a-f0-9-]+\/takes\/[a-f0-9-]+$/.test(url.pathname)) {
      const parts = url.pathname.split('/'); const value = await bodyJson(request);
      json(response, 200, await sourceStore.patchTake(parts[3], parts[5], value.patch || value, value.expectedRevision));
    } else if (request.method === 'DELETE' && /^\/api\/sources\/[a-f0-9-]+\/takes\/[a-f0-9-]+$/.test(url.pathname)) {
      const parts = url.pathname.split('/'); const value = await bodyJson(request);
      json(response, 200, await sourceStore.deleteTake(parts[3], parts[5], value.expectedRevision));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/advisor$/.test(url.pathname)) {
      const sourceId = url.pathname.split('/')[3];
      const { takeId, reportId, revision, intent } = await bodyJson(request);
      const record = await sourceStore.read(sourceId);
      if (!record || record.revision !== revision) throw Object.assign(new Error('Source revision conflict.'), { status: 409 });
      if (typeof intent !== 'string' || !intent.trim() || intent.length > 500) throw Object.assign(new Error('Mục tiêu xử lý không hợp lệ.'), { status: 400 });
      if (!record.reports.some(item => item.id === reportId && item.targetType === 'take' && item.targetId === takeId)) {
        throw Object.assign(new Error('Cần đo take trước khi yêu cầu tư vấn.'), { status: 404 });
      }
      const stored = await sourceStore.readReport(sourceId, reportId);
      json(response, 200, { plan: buildPlan({ sourceId, takeId, reportId, revision, intent: intent.trim() }, stored.report) });
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/difference$/.test(url.pathname)) {
      json(response, 202, await startSourceDifference(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/analyze$/.test(url.pathname)) {
      const value = await bodyJson(request);
      json(response, 202, await startSourceAnalyze(url.pathname.split('/')[3], value));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/compare-takes$/.test(url.pathname)) {
      json(response, 202, await startTakeCompare(url.pathname.split('/')[3]));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/vocal-qc$/.test(url.pathname)) {
      json(response, 202, await startSourceVocalQc(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/sections$/.test(url.pathname)) {
      json(response, 202, await startSourceSection(url.pathname.split('/')[3], await bodyJson(request)));
    } else if (request.method === 'GET' && /^\/api\/sources\/[a-f0-9-]+\/reports\/[a-f0-9-]+$/.test(url.pathname)) {
      const parts = url.pathname.split('/');
      json(response, 200, await sourceStore.readReport(parts[3], parts[5]));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/versions$/.test(url.pathname)) {
      const value = await bodyJson(request);
      json(response, 202, await startSourceVersion(url.pathname.split('/')[3], value));
    } else if (request.method === 'DELETE' && /^\/api\/sources\/[a-f0-9-]+\/versions\/[a-f0-9-]+$/.test(url.pathname)) {
      const parts = url.pathname.split('/'); const value = await bodyJson(request);
      json(response, 200, await sourceStore.deleteVersion(parts[3], parts[5], value.expectedRevision));
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/versions\/[a-f0-9-]+\/approve$/.test(url.pathname)) {
      const parts = url.pathname.split('/'); const value = await bodyJson(request);
      if (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 1 ||
        (value.approved !== undefined && typeof value.approved !== 'boolean')) {
        throw Object.assign(new Error('Duyệt version yêu cầu revision hiện tại.'), { status: 400 });
      }
      const approved = await sourceStore.approve(parts[3], parts[5], value.approved !== false, value.expectedRevision);
      const approvalRequestCleared = await approvalRequests.delete(parts[3], parts[5])
        .then(() => true, () => false);
      await audit({ actor: 'local-ui', operation: 'manual-approval', sourceId: parts[3], versionId: parts[5],
        inputRevision: value.expectedRevision, outputRevision: approved.revision, approved: value.approved !== false, approvalRequestCleared })
        .catch(error => console.error('Audit write failed:', error.code));
      json(response, 200, approved);
    } else if (request.method === 'GET' && /^\/api\/sources\/[a-f0-9-]+\/versions\/[a-f0-9-]+\/export\/(audio|chain)$/.test(url.pathname)) {
      const [, , , sourceId, , versionId, , output] = url.pathname.split('/');
      sourceStore.assertSettled(sourceId);
      await guardWorkspacePath(dataRoot, sourceStore.sourceFile(sourceId));
      await guardWorkspacePath(dataRoot, sourceStore.backupFile(sourceId));
      const record = await sourceStore.read(sourceId);
      const version = record?.versions.find(item => item.id === versionId);
      if (!version || record.approvedVersionId !== versionId) {
        throw Object.assign(new Error('Duyệt version trước khi xuất bản đã xử lý.'), { status: 409 });
      }
      const filename = sourceStore.versionPath(sourceId, version);
      await guardWorkspacePath(dataRoot, filename);
      if (output === 'chain') {
        json(response, 200, { sourceId, takeId: version.takeId, versionId, sourceRevision: record.revision,
          sha256: await audioChecksum(filename), steps: version.steps, metrics: version.metrics });
      } else {
        response.setHeader('Content-Disposition', `attachment; filename="approved-${versionId}.wav"`);
        await serveSourceAudio(request, response, filename, 'audio/wav');
      }
      return true;
    } else if (request.method === 'GET' && /^\/api\/sources\/[a-f0-9-]+\/versions\/[a-f0-9-]+\/audio$/.test(url.pathname)) {
      const parts = url.pathname.split('/'); const record = await sourceStore.read(parts[3]);
      const version = record?.versions.find(item => item.id === parts[5]); if (!version) throw Object.assign(new Error('Không tìm thấy version.'), { status: 404 });
      await serveSourceAudio(request, response, sourceStore.versionPath(parts[3], version), 'audio/wav'); return true;
    } else if (request.method === 'POST' && /^\/api\/sources\/[a-f0-9-]+\/adopt$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      const { versionId, expectedRevision } = await bodyJson(request);
      const asset = await sourceStore.serialize(id, async () => {
        sourceStore.assertSettled(id);
        const record = await sourceStore.read(id);
        const version = record?.versions.find(item => item.id === versionId);
        if (!version) throw Object.assign(new Error('Không tìm thấy version để đưa vào dự án.'), { status: 404 });
        if (record.approvedVersionId !== versionId || (expectedRevision !== undefined && expectedRevision !== record.revision)) {
          throw Object.assign(new Error('Cần duyệt đúng version hiện tại trước khi đưa vào dự án.'), { status: 409 });
        }
        const assetId = randomUUID();
        const versionPath = sourceStore.versionPath(id, version);
        await guardWorkspacePath(dataRoot, versionPath);
        await audit({ actor: 'local-ui', operation: 'adopt-approved-version', stage: 'intent', sourceId: id, versionId,
          revision: record.revision, assetId, sha256: await audioChecksum(versionPath) });
        return adoptVersion({ versionPath, mediaRoot, name: `${record.title} - master.wav`, id: assetId, journal,
          event: { operation: 'adopt-approved-version', actor: 'local-ui', sourceId: id, versionId, inputRevision: record.revision } });
      });
      const recorded = await audit({ actor: 'local-ui', operation: 'adopt-approved-version', stage: 'committed',
        sourceId: id, versionId, assetId: asset.id }).then(() => true, () => false);
      json(response, 201, recorded ? asset : { ...asset, reconciliationRequired: true });
    } else if (request.method === 'GET' && url.pathname === '/api/projects') {
      json(response, 200, await projectStore.list());
    } else if (request.method === 'POST' && url.pathname === '/api/projects') {
      const value = await bodyJson(request);
      json(response, 200, await serializeMediaUse(() => projectStore.save(value.project, value.expectedRevision, ['manual', 'import'].includes(value.reason) ? value.reason : 'auto')));
    } else if (request.method === 'POST' && url.pathname === '/api/projects/import') {
      json(response, 201, await serializeMediaUse(() => receivePackage(request, dataRoot, mediaRoot, projectStore)));
    } else if (request.method === 'GET' && url.pathname === '/api/settings') {
      json(response, 200, await projectStore.settings());
    } else if (request.method === 'PUT' && url.pathname === '/api/settings') {
      json(response, 200, await projectStore.saveSettings(await bodyJson(request)));
    } else if (request.method === 'GET' && url.pathname === '/api/storage') {
      json(response, 200, await storageReport({ mediaRoot, jobsRoot, importsRoot, projectStore, jobs, activeJob, sourcesRoot }));
    } else if (request.method === 'POST' && url.pathname === '/api/storage/clean') {
      const options = await bodyJson(request);
      json(response, 200, await serializeMediaUse(() => cleanStorage(options, { mediaRoot, jobsRoot, importsRoot, projectStore, jobs, activeJob, retireMedia })));
    } else if (request.method === 'GET' && /^\/api\/projects\/[a-f0-9-]+$/.test(url.pathname)) {
      const record = await projectStore.read(url.pathname.split('/')[3]);
      json(response, record ? 200 : 404, record || { error: 'Không tìm thấy dự án.' });
    } else if (request.method === 'GET' && /^\/api\/projects\/[a-f0-9-]+\/backups$/.test(url.pathname)) {
      json(response, 200, { backups: await projectStore.backups(url.pathname.split('/')[3]) });
    } else if (request.method === 'POST' && /^\/api\/projects\/[a-f0-9-]+\/restore$/.test(url.pathname)) {
      const value = await bodyJson(request); json(response, 200, await serializeMediaUse(() => projectStore.restore(url.pathname.split('/')[3], value.revision, value.expectedRevision)));
    } else if (request.method === 'DELETE' && /^\/api\/projects\/[a-f0-9-]+$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3]; const value = await bodyJson(request);
      const result = await projectStore.delete(id, value.expectedRevision); packageCache.delete(id); json(response, 200, result);
    } else if (request.method === 'POST' && /^\/api\/projects\/[a-f0-9-]+\/package-check$/.test(url.pathname)) {
      const value = await bodyJson(request); const id = url.pathname.split('/')[3]; const record = await projectStore.read(id);
      if (!record) throw new Error('Không tìm thấy dự án.');
      if (record.revision !== value.revision) throw Object.assign(new Error('Dự án đã thay đổi. Hãy lưu lại trước khi đóng gói.'), { status: 409, current: record });
      const bundle = await preparePackage(record, media); packageCache.set(id, { bundle, expires: Date.now() + 60000 });
      while (packageCache.size > 4) packageCache.delete(packageCache.keys().next().value);
      json(response, 200, { size: bundle.size, assets: bundle.manifest.assets.length });
    } else if (request.method === 'GET' && /^\/api\/projects\/[a-f0-9-]+\/package$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3]; const record = await projectStore.read(id);
      if (!record) throw new Error('Không tìm thấy dự án.');
      if (record.revision !== url.searchParams.get('revision')) throw Object.assign(new Error('Dự án đã thay đổi. Hãy đóng gói lại từ bản hiện tại.'), { status: 409, current: record });
      const cached = packageCache.get(id); const bundle = cached && cached.expires > Date.now() && cached.bundle.revision === record.revision ? cached.bundle : await preparePackage(record, media);
      await sendPackage(response, bundle);
    } else if (request.method === 'POST' && url.pathname === '/api/media') {
      const type = String(request.headers['content-type'] || '').split(';')[0];
      if (!type.startsWith('audio/') && !['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'video/mp4', 'video/webm'].includes(type)) throw new Error('Chỉ nhận file nhạc, ảnh hoặc video nền MP4/WebM.');
      const id = randomUUID(); const destination = path.join(mediaRoot, id + '.bin'); let size = 0;
      const limiter = new Transform({ transform(chunk, encoding, callback) { size += chunk.length; if (size > 512 * 1024 * 1024) callback(new Error('File vượt giới hạn 512 MB.')); else callback(null, chunk); } });
      const name = decodeURIComponent(String(request.headers['x-file-name'] || 'media')).slice(0, 200);
      const temporary = request.headers['x-luma-temporary'] === 'true';
      try {
        await pipeline(request, limiter, createWriteStream(destination + '.part'));
        if (!size) throw new Error('File rỗng.');
        await syncFile(destination + '.part');
        const committed = await journal.publish({ primary: path.join(mediaRoot, id + '.json'),
          value: { id, name, type, size, ...(temporary ? { temporary: true } : {}) },
          assets: [destination], rollback: [destination, destination + '.part'],
          stage: () => rename(destination + '.part', destination), event: { operation: 'media-upload', assetId: id, actor: 'local-ui' } });
        if (committed.pending) throw Object.assign(new Error('Media uploaded; transaction recovery is pending.'), { status: 503, preserveAssets: true });
      } catch (error) {
        await rm(destination + '.part', { force: true }).catch(() => {});
        if (!error.preserveAssets) await rm(destination, { force: true }).catch(() => {});
        throw error;
      }
      json(response, 201, { id, name, type, size, url: `/api/media/${id}` });
    } else if (request.method === 'POST' && /^\/api\/media\/[a-f0-9-]+\/extract-audio$/.test(url.pathname)) {
      if (activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ trước khi lấy âm thanh video.');
      const source = await media(url.pathname.split('/')[3]);
      if (!['video/mp4', 'video/webm'].includes(source.type)) throw new Error('Chỉ trích âm thanh từ video nền MP4 hoặc WebM.');
      const id = randomUUID(); const destination = path.join(mediaRoot, id + '.bin'); const temporary = destination + '.part';
      const signal = AbortSignal.timeout(5 * 60 * 1000);
      const asset = { id, name: `${source.name.replace(/\.[^.]+$/, '')} (âm thanh).m4a`, type: 'audio/mp4' };
      try {
        await runFFmpeg(['-y', '-i', source.path, '-map', '0:a:0', '-vn', '-sn', '-dn', '-t', '600', '-ac', '2', '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', temporary], signal);
        const info = await stat(temporary); if (!info.size) throw new Error('File âm thanh trích ra rỗng.');
        await syncFile(temporary);
        asset.size = info.size;
        const committed = await journal.publish({ primary: path.join(mediaRoot, id + '.json'), value: asset,
          assets: [destination], rollback: [temporary, destination], stage: () => rename(temporary, destination),
          event: { operation: 'extract-audio', actor: 'local-ui', assetId: id, sourceId: source.id } });
        if (committed.pending) throw Object.assign(new Error('Extracted audio is awaiting recovery.'), { status: 503, preserveAssets: true });
      } catch (error) {
        if (error.preserveAssets) throw error;
        await rm(temporary, { force: true }); await rm(destination, { force: true });
        throw new Error(signal.aborted ? 'Trích âm thanh quá lâu. Hãy thử video ngắn hơn.' : 'Video nền không có track âm thanh đọc được.');
      }
      json(response, 201, { ...asset, url: `/api/media/${id}` });
    } else if (request.method === 'DELETE' && /^\/api\/media\/[a-f0-9-]+$/.test(url.pathname)) {
      const id = url.pathname.split('/').at(-1); const source = await media(id);
      if (!source.temporary) throw Object.assign(new Error('Chỉ xóa được file tạm do công cụ âm thanh tải lên.'), { status: 403 });
      await removeTemporaryMedia([source]); json(response, 200, { removed: true });
    } else if (request.method === 'GET' && /^\/api\/media\/[a-f0-9-]+$/.test(url.pathname)) {
      const asset = await media(url.pathname.split('/').at(-1)); const info = await stat(asset.path);
      const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      const start = range ? Number(range[1]) : 0; const end = range && range[2] ? Math.min(info.size - 1, Number(range[2])) : info.size - 1;
      if (start > end || start >= info.size) { response.writeHead(416).end(); return true; }
      response.writeHead(range ? 206 : 200, { 'Content-Type': asset.type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:", ...(range ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}) });
      createReadStream(asset.path, { start, end }).pipe(response);
    } else if (request.method === 'POST' && url.pathname === '/api/audio-tools') {
      const payload = await bodyJson(request);
      try { json(response, 202, await startAudioTool(payload)); }
      catch (error) {
        const ids = payload.tool === 'join' ? payload.sourceIds : [payload.sourceId];
        if (Array.isArray(ids)) await Promise.all(ids.map(id => uuid(id) ? media(id).then(source => removeTemporaryMedia([source])).catch(() => {}) : Promise.resolve()));
        throw error;
      }
    } else if (request.method === 'POST' && url.pathname === '/api/short') {
      const payload = await bodyJson(request);
      try { json(response, 202, await startShortJob(payload)); }
      catch (error) {
        if (uuid(payload.sourceId)) await media(payload.sourceId).then(source => removeTemporaryMedia([source])).catch(() => {});
        throw error;
      }
    } else if (request.method === 'POST' && ['/api/align', '/api/export'].includes(url.pathname)) {
      json(response, 202, await startJob(url.pathname.endsWith('align') ? 'align' : 'export', await bodyJson(request), origin));
    } else if (request.method === 'GET' && /^\/api\/jobs\/[a-f0-9-]+$/.test(url.pathname)) {
      const job = await readJob(url.pathname.split('/').at(-1)); if (!job) throw new Error('Không tìm thấy tác vụ.'); json(response, 200, describe(job));
    } else if (request.method === 'POST' && /^\/api\/jobs\/[a-f0-9-]+\/cancel$/.test(url.pathname)) {
      const job = await readJob(url.pathname.split('/')[3]); if (!job) throw new Error('Không tìm thấy tác vụ.');
      if (job.state === 'running') { job.message = 'Đang hủy tác vụ…'; job.controller.abort(); } json(response, 200, describe(job));
    } else if (request.method === 'POST' && /^\/api\/jobs\/[a-f0-9-]+\/album\/discard-work$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      const job = await readJob(id);
      const value = await bodyJson(request);
      if (value.confirm !== true || activeJob === id || job?.type !== 'album-render'
        || !['interrupted', 'reconciliation_required'].includes(job.state)) {
        throw Object.assign(new Error('Only inactive interrupted album staging can be discarded.'), { status: 409 });
      }
      const work = path.join(jobsRoot, id, 'work');
      await guardWorkspacePath(dataRoot, work);
      await audit({ actor: 'local-ui', jobId: id, operation: 'discard-album-staging-authorized' });
      await rm(work, { recursive: true, force: true });
      json(response, 200, { id, state: job.state, staging: 'discarded' });
    } else if (request.method === 'POST' && /^\/api\/jobs\/[a-f0-9-]+\/album\/approve$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      const job = await readJob(id);
      const value = await bodyJson(request);
      if (value.confirm !== true || job?.type !== 'album-render' || job.state !== 'done') {
        throw Object.assign(new Error('Explicit approval of a completed album job is required.'), { status: 409 });
      }
      const { albumId, revision } = job.result.report;
      const { approval, finalUrl } = await albumStore.mutate(albumId, revision,
        () => deliveryApproval(id, job, value.kind ?? 'audio', true));
      json(response, 200, { approval, finalUrl });
    } else if (request.method === 'GET' && /^\/api\/jobs\/[a-f0-9-]+\/album\/(audio|video|preview|qc|final)$/.test(url.pathname)) {
      const [, , , id, , output] = url.pathname.split('/');
      const job = await readJob(id);
      if (job?.type !== 'album-render' || job.state !== 'done') throw Object.assign(new Error('Album output unavailable.'), { status: 404 });
      const extension = job.result.extension;
      if (output === 'final') {
        const kind = url.searchParams.get('kind') ?? 'audio';
        const { audio } = await deliveryApproval(id, job, kind, false);
        const suffix = kind === 'video' ? 'mp4' : extension;
        response.setHeader('Content-Disposition', `attachment; filename="${job.result.report.edition}-approved.${suffix}"`);
        await serveSourceAudio(request, response, audio, kind === 'video' ? 'video/mp4' : `audio/${extension}`);
      } else if (output === 'video' || output === 'preview') {
        if (!(output === 'video' ? job.result.videoUrl : job.result.videoPreviewUrl)) throw Object.assign(new Error('Album video unavailable.'), { status: 404 });
        await serveSourceAudio(request, response, path.join(jobsRoot, id, output === 'video' ? 'album.mp4' : 'preview.mp4'), 'video/mp4');
      } else if (output === 'audio') {
        await serveSourceAudio(request, response, path.join(jobsRoot, id, `album.${extension}`), `audio/${extension}`);
      } else {
        const report = job.result.report;
        const approvals = {};
        for (const kind of Object.keys(report.delivery ?? {})) {
          if (kind === 'audio' && report.radio) continue;
          const marker = path.join(jobsRoot, id, `${kind}-approval.json`);
          await guardWorkspacePath(dataRoot, marker);
          if (!(await stat(marker).catch(error => { if (error.code === 'ENOENT') return null; throw error; }))) continue;
          const delivery = await deliveryApproval(id, job, kind, false).catch(error => {
            if (error.status === 409 || error.status === 503) return null;
            throw error;
          });
          if (delivery) approvals[kind] = { ...delivery.approval, stale: Boolean(delivery.stale) };
        }
        const updatedReport = { ...report, ...(Object.keys(approvals).length ? { approvals } : {}) };
        if (!report.radio) json(response, 200, updatedReport);
        else {
          const approval = await radioApproval(id, job, false).then(result => result.approval, error => {
            if (error.status === 409) return null;
            throw error;
          });
          if (!approval) json(response, 200, updatedReport);
          else {
            const current = await albumStore.read(report.albumId);
            const stale = current.recovered || current.revision !== approval.revision;
            json(response, 200, { ...updatedReport, radio: { ...report.radio, approvalState: stale ? 'approved_stale' : 'approved', approval } });
          }
        }
      }
      return true;
    } else if (request.method === 'GET' && /^\/api\/jobs\/[a-f0-9-]+\/difference\.wav$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      const job = await readJob(id);
      if (job?.type !== 'source-difference' || job.state !== 'done') throw Object.assign(new Error('Difference unavailable.'), { status: 404 });
      await serveSourceAudio(request, response, path.join(jobsRoot, id, 'difference.wav'), 'audio/wav'); return true;
    } else if (request.method === 'GET' && /^\/api\/jobs\/[a-f0-9-]+\/transition\/(head|tail)\.wav$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      const job = await readJob(id);
      if (job?.type !== 'album-transition' || job.state !== 'done') throw Object.assign(new Error('Preview unavailable.'), { status: 404 });
      await serveSourceAudio(request, response, path.join(jobsRoot, id, url.pathname.endsWith('head.wav') ? 'head.wav' : 'tail.wav'), 'audio/wav'); return true;
    } else if (request.method === 'GET' && /^\/api\/jobs\/[a-f0-9-]+\/source-preview\/(original|processed)$/.test(url.pathname)) {
      const [, , , jobId, , variant] = url.pathname.split('/');
      const job = await readJob(jobId);
      if (job?.type !== 'source-preview' || job.state !== 'done') throw Object.assign(new Error('Preview unavailable.'), { status: 404 });
      await serveSourceAudio(request, response, path.join(jobsRoot, jobId, variant === 'original' ? 'original.wav' : 'preview.wav'), 'audio/wav'); return true;
    } else if (request.method === 'GET' && /^\/api\/jobs\/[a-f0-9-]+\/download$/.test(url.pathname)) {
      const job = await readJob(url.pathname.split('/')[3]);
      if (job?.type === 'audio-tools' && job.state === 'done') {
        const file = job.result?.files?.find(item => item.key === url.searchParams.get('file'));
        if (!file) throw new Error('Không tìm thấy file âm thanh này.');
        const filename = file.key === 'joined' ? 'joined.wav' : file.key === 'cleaned' ? 'cleaned.wav' : file.key === 'master' ? (file.mime === 'audio/flac' ? 'master.flac' : 'master.wav') : file.key === 'beat' ? 'beat.wav' : `${file.key}.wav`;
        const outputPath = path.join(jobsRoot, job.id, filename); const info = await stat(outputPath);
        const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
        const start = range ? Number(range[1]) : 0; const end = range && range[2] ? Math.min(info.size - 1, Number(range[2])) : info.size - 1;
        if (start > end || start >= info.size) { response.writeHead(416).end(); return true; }
        const preview = url.searchParams.get('preview') === '1';
        response.writeHead(range ? 206 : 200, { 'Content-Type': file.mime, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Content-Disposition': `${preview ? 'inline' : 'attachment'}; filename="${file.filename}"`, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}) }); createReadStream(outputPath, { start, end }).pipe(response);
      } else if (job?.type === 'short' && job.state === 'done') {
        const file = job.result?.files?.find(item => item.key === url.searchParams.get('file'));
        if (!file) throw new Error('Không tìm thấy short này.');
        const outputPath = path.join(jobsRoot, job.id, file.filename); const info = await stat(outputPath);
        const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
        const start = range ? Number(range[1]) : 0; const end = range && range[2] ? Math.min(info.size - 1, Number(range[2])) : info.size - 1;
        if (start > end || start >= info.size) { response.writeHead(416).end(); return true; }
        const preview = url.searchParams.get('preview') === '1';
        response.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Content-Disposition': `${preview ? 'inline' : 'attachment'}; filename="${file.filename}"`, ...(range ? { 'Content-Range': `bytes ${start}-${end}/${info.size}` } : {}) }); createReadStream(outputPath, { start, end }).pipe(response);
      } else {
        if (job?.state !== 'done' || job.type !== 'export') throw Object.assign(new Error('Video chưa sẵn sàng.'), { status: 404 });
        const preview = url.searchParams.get('preview') === '1';
        const outputPath = path.join(jobsRoot, job.id, 'video.mp4');
        response.setHeader('Content-Disposition', `${preview ? 'inline' : 'attachment'}; filename="Minh-Am-Studio-video.mp4"`);
        await serveSourceAudio(request, response, outputPath, 'video/mp4');
      }
    } else json(response, 404, { error: 'Không tìm thấy API.' });
  } catch (error) { if (!response.headersSent) json(response, error.status || 400, { error: error.message, ...(error.current ? { current: error.current } : {}) }); else response.end(); }
  return true;
}
