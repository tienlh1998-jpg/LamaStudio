import { readdir, readFile, lstat, rm } from 'node:fs/promises';
import path from 'node:path';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MEDIA_GRACE_MS = 10 * 60 * 1000;
const IMPORT_MAX_AGE_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const VIDEO_BUCKETS = [1, 7, 30];

async function fileInfo(filename) {
  try { const info = await lstat(filename); return info.isFile() ? info : null; } catch { return null; }
}
async function folderInfo(folder) {
  try { const info = await lstat(folder); return info.isDirectory() ? info : null; } catch { return null; }
}
async function folderStats(folder) {
  let bytes = 0; let files = 0;
  let entries = [];
  try { entries = await readdir(folder, { withFileTypes: true }); } catch { return { bytes, files }; }
  for (const entry of entries) {
    const child = path.join(folder, entry.name);
    if (entry.isDirectory()) { const nested = await folderStats(child); bytes += nested.bytes; files += nested.files; }
    else if (entry.isFile()) { const info = await fileInfo(child); if (info) { bytes += info.size; files += 1; } }
  }
  return { bytes, files };
}
async function projectReferences(projectStore) {
  const listing = await projectStore.list();
  const assets = new Set(); let warnings = listing.warnings?.length || 0;
  const collect = record => {
    if (record?.project?.audioAsset) assets.add(record.project.audioAsset);
    if (record?.project?.alignmentVocalAsset) assets.add(record.project.alignmentVocalAsset);
    if (record?.project?.backgroundAsset) assets.add(record.project.backgroundAsset);
    for (const slide of record?.project?.backgroundSlides || []) if (slide?.asset) assets.add(slide.asset);
    if (record?.project?.backgroundAudioAsset) assets.add(record.project.backgroundAudioAsset);
    if (record?.project?.overlay?.asset) assets.add(record.project.overlay.asset);
  };
  for (const record of listing.projects) {
    collect(record);
    try {
      for (const name of await projectStore.backupNames(record.project.id)) {
        try { collect(await projectStore.envelope(path.join(projectStore.folder(record.project.id), 'backups', name))); }
        catch { warnings += 1; }
      }
    } catch { warnings += 1; }
  }
  return { assets, warnings };
}
async function isVideoJob(folder, job) {
  if (job?.type === 'export' || job?.type === 'short') return true;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isFile() && /\.mp4$/i.test(entry.name)) return true;
  }
  return false;
}
async function mediaInventory(mediaRoot, referenced) {
  const now = Date.now();
  let names = [];
  try { names = await readdir(mediaRoot); } catch { return { count: 0, bytes: 0, orphanAssets: 0, orphanAssetBytes: 0, orphans: [] }; }
  const metadata = new Set();
  const orphans = [];
  let count = 0; let bytes = 0; let orphanAssets = 0; let orphanAssetBytes = 0;
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!UUID.test(id)) continue;
    metadata.add(id);
    const info = await fileInfo(path.join(mediaRoot, id + '.bin'));
    if (!info) continue;
    count += 1; bytes += info.size;
    if (referenced.has(id) || now - info.mtimeMs < MEDIA_GRACE_MS) continue;
    orphanAssets += 1; orphanAssetBytes += info.size;
    let meta = {};
    try { meta = JSON.parse(await readFile(path.join(mediaRoot, name), 'utf8')); } catch {}
    orphans.push({ id, name: typeof meta.name === 'string' ? meta.name.slice(0, 200) : '', type: typeof meta.type === 'string' ? meta.type.slice(0, 100) : '', size: info.size, modifiedAt: info.mtimeMs });
  }
  for (const name of names) {
    if (!name.endsWith('.bin') && !name.endsWith('.part')) continue;
    const id = name.endsWith('.bin') ? name.slice(0, -4) : name.slice(0, -9);
    if (!UUID.test(id) || (name.endsWith('.bin') && metadata.has(id))) continue;
    const info = await fileInfo(path.join(mediaRoot, name));
    if (!info || now - info.mtimeMs < MEDIA_GRACE_MS) continue;
    orphans.push({ id: `${id}${name.endsWith('.part') ? ' (part)' : ''}`, name, type: '', size: info.size, modifiedAt: info.mtimeMs });
  }
  return { count, bytes, orphanAssets, orphanAssetBytes, orphans };
}
async function jobInventory(jobsRoot, jobs) {
  const now = Date.now();
  let entries = [];
  try { entries = await readdir(jobsRoot, { withFileTypes: true }); } catch {}
  const list = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
    const folder = path.join(jobsRoot, entry.name);
    const info = await folderInfo(folder);
    if (!info) continue;
    const stats = await folderStats(folder);
    list.push({ id: entry.name, bytes: stats.bytes, files: stats.files, video: await isVideoJob(folder, jobs.get(entry.name)), state: jobs.get(entry.name)?.state || null, modifiedAt: info.mtimeMs });
  }
  const audio = list.filter(job => !job.video); const video = list.filter(job => job.video);
  const buckets = Object.fromEntries(VIDEO_BUCKETS.map(days => [days, { count: 0, bytes: 0 }]));
  buckets.all = { count: 0, bytes: 0 };
  for (const job of video) {
    buckets.all.count += 1; buckets.all.bytes += job.bytes;
    for (const days of VIDEO_BUCKETS) if (now - job.modifiedAt >= days * DAY_MS) { buckets[days].count += 1; buckets[days].bytes += job.bytes; }
  }
  return {
    count: list.length, bytes: list.reduce((sum, job) => sum + job.bytes, 0),
    audio: { count: audio.length, bytes: audio.reduce((sum, job) => sum + job.bytes, 0) },
    video: { count: video.length, bytes: video.reduce((sum, job) => sum + job.bytes, 0), buckets }
  };
}
async function importInventory(importsRoot) {
  let entries = [];
  try { entries = await readdir(importsRoot, { withFileTypes: true }); } catch { return { count: 0, bytes: 0, stale: 0 }; }
  const now = Date.now(); let count = 0; let bytes = 0; let stale = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.zip')) continue;
    const info = await fileInfo(path.join(importsRoot, entry.name));
    if (!info) continue;
    count += 1; bytes += info.size;
    if (now - info.mtimeMs >= IMPORT_MAX_AGE_MS) stale += 1;
  }
  return { count, bytes, stale };
}


async function sourceInventory(sourcesRoot) {
  let entries = [];
  try { entries = await readdir(sourcesRoot, { withFileTypes: true }); } catch { return { count: 0, bytes: 0, versionsBytes: 0, reportsBytes: 0 }; }
  let count = 0; let bytes = 0; let versionsBytes = 0; let reportsBytes = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(sourcesRoot, entry.name);
    if (!await folderInfo(folder)) continue;
    const stats = await folderStats(folder); count += 1; bytes += stats.bytes;
    const versions = await folderStats(path.join(folder, 'versions')); versionsBytes += versions.bytes;
    const reports = await folderStats(path.join(folder, 'reports')); reportsBytes += reports.bytes;
  }
  return { count, bytes, versionsBytes, reportsBytes };
}
export async function storageReport({ mediaRoot, jobsRoot, importsRoot, projectStore, jobs = new Map(), activeJob = null, sourcesRoot = '' }) {
  const references = await projectReferences(projectStore);
  const media = await mediaInventory(mediaRoot, references.assets);
  const jobsInfo = await jobInventory(jobsRoot, jobs);
  const imports = await importInventory(importsRoot);
  const sources = sourcesRoot ? await sourceInventory(sourcesRoot) : { count: 0, bytes: 0, versionsBytes: 0, reportsBytes: 0 };
  return {
    media: {
      count: media.count, bytes: media.bytes, usedCount: media.count - media.orphanAssets, usedBytes: media.bytes - media.orphanAssetBytes,
      orphanCount: media.orphans.length, orphanBytes: media.orphans.reduce((sum, item) => sum + item.size, 0),
      orphans: media.orphans.slice(0, 20), graceMinutes: MEDIA_GRACE_MS / 60000
    },
    jobs: jobsInfo,
    imports,
    sources,
    projectWarnings: references.warnings,
    activeJob
  };
}

export async function cleanStorage({ media = false, audioJobs = false, videoOlderThanDays = null } = {}, { mediaRoot, jobsRoot, importsRoot, projectStore, jobs = new Map(), activeJob = null }) {
  const wantsMedia = media === true;
  const wantsAudio = audioJobs === true;
  const wantsVideo = videoOlderThanDays !== null && videoOlderThanDays !== undefined;
  if (!wantsMedia && !wantsAudio && !wantsVideo) throw new Error('Chưa chọn nội dung cần dọn.');
  let videoDays = 0;
  if (wantsVideo) {
    videoDays = Number(videoOlderThanDays);
    if (!Number.isFinite(videoDays) || videoDays < 0 || videoDays > 3650) throw new Error('Mốc video cần là số ngày từ 0 đến 3650.');
  }
  if ((wantsMedia || wantsAudio) && activeJob) throw new Error('Đang có tác vụ xử lý. Hãy chờ hoặc hủy tác vụ trước khi dọn dẹp.');
  const now = Date.now();
  const result = { media: { removed: 0, bytes: 0 }, audioJobs: { removed: 0, bytes: 0 }, videoJobs: { removed: 0, bytes: 0 }, imports: { removed: 0, bytes: 0 }, projectWarnings: 0 };

  if (wantsMedia) {
    const references = await projectReferences(projectStore);
    result.projectWarnings = references.warnings;
    if (references.warnings) throw new Error('Có dự án hoặc bản dự phòng không đọc được. Hãy kiểm tra các bản lưu trước khi dọn media.');
    let names = [];
    try { names = await readdir(mediaRoot); } catch {}
    const metadata = new Set();
    for (const name of names) if (name.endsWith('.json') && UUID.test(name.slice(0, -5))) metadata.add(name.slice(0, -5));
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      if (!UUID.test(id)) continue;
      const bin = path.join(mediaRoot, id + '.bin'); const info = await fileInfo(bin);
      if (!info || references.assets.has(id) || now - info.mtimeMs < MEDIA_GRACE_MS) continue;
      await Promise.all([rm(bin, { force: true }), rm(path.join(mediaRoot, name), { force: true })]);
      result.media.removed += 1; result.media.bytes += info.size;
    }
    for (const name of names) {
      if (!name.endsWith('.bin') && !name.endsWith('.part')) continue;
      const id = name.endsWith('.bin') ? name.slice(0, -4) : name.slice(0, -9);
      if (!UUID.test(id) || (name.endsWith('.bin') && metadata.has(id))) continue;
      const file = path.join(mediaRoot, name); const info = await fileInfo(file);
      if (!info || now - info.mtimeMs < MEDIA_GRACE_MS) continue;
      await rm(file, { force: true });
      result.media.removed += 1; result.media.bytes += info.size;
    }
  }

  if (wantsAudio || wantsVideo) {
    let entries = [];
    try { entries = await readdir(jobsRoot, { withFileTypes: true }); } catch {}
    for (const entry of entries) {
      if (!entry.isDirectory() || !UUID.test(entry.name) || entry.name === activeJob) continue;
      const folder = path.join(jobsRoot, entry.name); const info = await folderInfo(folder);
      if (!info || jobs.get(entry.name)?.state === 'running') continue;
      const stats = await folderStats(folder);
      const video = await isVideoJob(folder, jobs.get(entry.name));
      if (wantsAudio && !video) {
        await rm(folder, { recursive: true, force: true }); jobs.delete(entry.name);
        result.audioJobs.removed += 1; result.audioJobs.bytes += stats.bytes;
      } else if (wantsVideo && video && now - info.mtimeMs >= videoDays * DAY_MS) {
        await rm(folder, { recursive: true, force: true }); jobs.delete(entry.name);
        result.videoJobs.removed += 1; result.videoJobs.bytes += stats.bytes;
      }
    }
  }

  if (wantsMedia || wantsAudio || wantsVideo) {
    let entries = [];
    try { entries = await readdir(importsRoot, { withFileTypes: true }); } catch {}
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.zip')) continue;
      const file = path.join(importsRoot, entry.name); const info = await fileInfo(file);
      if (!info || now - info.mtimeMs < IMPORT_MAX_AGE_MS) continue;
      await rm(file, { force: true });
      result.imports.removed += 1; result.imports.bytes += info.size;
    }
  }

  return result;
}
