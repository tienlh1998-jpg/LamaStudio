import { mkdir, readFile, readdir, rename, rm, stat, copyFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import path from 'node:path';
import { atomicJson } from './project-store.mjs';
import { normalizeSteps } from './effect-registry.mjs';
import { guardWorkspacePath } from './mcp-service.mjs';
export { normalizeSteps } from './effect-registry.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const SOURCE_MIME_EXT = {
  'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/mp4': '.m4a',
  'audio/flac': '.flac', 'audio/ogg': '.ogg', 'audio/aac': '.aac', 'audio/webm': '.webm'
};
const failure = (message, status = 400, current) => Object.assign(new Error(message), { status, current });
const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const validRevision = value => Number.isInteger(value) && value > 0;
const checksum = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function validateRecord(record, id) {
  if (!record || record.schema !== 1 || record.id !== id || !validRevision(record.revision) || typeof record.title !== 'string' || !['takes', 'versions', 'reports'].every(key => Array.isArray(record[key]) && record[key].every(item => item && typeof item === 'object' && UUID.test(item.id)))) throw failure('Metadata Nguồn nhạc không hợp lệ.', 422);
  return record;
}

export class SourceStore {
  constructor(dataRoot, journal) { this.dataRoot = dataRoot; this.root = path.join(dataRoot, 'sources'); this.queues = new Map(); this.journal = journal; }
  folder(id) { if (!UUID.test(id)) throw failure('Mã nguồn nhạc không hợp lệ.'); return path.join(this.root, id); }
  sourceFile(id) { return path.join(this.folder(id), 'source.json'); }
  backupFile(id) { return path.join(this.folder(id), 'source.backup.json'); }
  assertSettled(id) {
    if (this.journal?.isPending(this.sourceFile(id))) throw failure('Nguồn nhạc có transaction đang chờ hoàn tất.', 503);
  }
  async writeRecord(record, { assets, assetHashes, rollback, retire, stage, event } = {}) {
    validateRecord(record, record.id);
    await guardWorkspacePath(this.dataRoot, this.sourceFile(record.id));
    if (this.journal) {
      const result = await this.journal.publish({ primary: this.sourceFile(record.id), value: record,
        backup: this.backupFile(record.id), snapshot: { schema: 1, record, checksum: checksum(record) },
        assets, assetHashes, rollback, retire, stage, expectedRevision: event?.inputRevision,
        event: { operation: 'source-save', sourceId: record.id, outputRevision: record.revision, ...event } });
      return !result.pending;
    }
    // The primary rename is the commit point. Callers may discard staged media only before it.
    await atomicJson(this.sourceFile(record.id), record);
    try {
      await guardWorkspacePath(this.dataRoot, this.backupFile(record.id));
      await atomicJson(this.backupFile(record.id), { schema: 1, record, checksum: checksum(record) });
      return true;
    } catch (error) {
      console.error('Source committed; recovery snapshot refresh failed:', record.id, error.code);
      return false;
    }
  }
  async commit(record, options) {
    const backedUp = await this.writeRecord(record, options);
    return { ...this.decorate(record), ...(!backedUp ? { backupPending: true } : {}) };
  }
  takePath(id, take) { const relative = String(take?.file || ''); if (!/^takes\/[a-f0-9-]{36}\.(mp3|wav|m4a|flac|ogg|aac|webm)$/.test(relative)) throw failure('Đường dẫn take không hợp lệ.'); return path.join(this.folder(id), relative); }
  versionPath(id, version) { const relative = String(version?.file || ''); if (!/^versions\/[a-f0-9-]{36}\.wav$/.test(relative)) throw failure('Đường dẫn version không hợp lệ.'); return path.join(this.folder(id), relative); }
  reportPath(id, reportId) { if (!UUID.test(reportId)) throw failure('Mã report không hợp lệ.'); return path.join(this.folder(id), 'reports', `${reportId}.json`); }
  tmpPath(id, jobId, name = '') { if (!UUID.test(jobId)) throw failure('Mã tác vụ không hợp lệ.'); return path.join(this.folder(id), 'tmp', jobId, name); }
  serialize(id, action) {
    const previous = this.queues.get(id) || Promise.resolve();
    const pending = previous.catch(() => {}).then(action); this.queues.set(id, pending);
    pending.finally(() => { if (this.queues.get(id) === pending) this.queues.delete(id); }).catch(() => {});
    return pending;
  }
  async readState(id) {
    await guardWorkspacePath(this.dataRoot, this.sourceFile(id));
    let missing = false;
    try { return { record: validateRecord(JSON.parse(await readFile(this.sourceFile(id), 'utf8')), id), recovered: false }; }
    catch (error) { missing = error.code === 'ENOENT'; }
    await guardWorkspacePath(this.dataRoot, this.backupFile(id));
    try {
      const backup = JSON.parse(await readFile(this.backupFile(id), 'utf8'));
      if (backup.schema !== 1 || checksum(backup.record) !== backup.checksum) throw failure('Bản dự phòng không toàn vẹn.', 422);
      return { record: validateRecord(backup.record, id), recovered: true };
    } catch (error) {
      if (missing && error.code === 'ENOENT') return { record: null, recovered: false };
      throw failure('Metadata Nguồn nhạc bị lỗi và chưa có bản dự phòng hợp lệ. Các file take/version vẫn được giữ nguyên.', 422);
    }
  }
  async raw(id) { return (await this.readState(id)).record; }
  ensureRecoverySnapshot(id) {
    return this.serialize(id, async () => {
      const state = await this.readState(id);
      if (!state.record || state.recovered) return state;
      const digest = checksum(state.record);
      await guardWorkspacePath(this.dataRoot, this.backupFile(id));
      try {
        const backup = JSON.parse(await readFile(this.backupFile(id), 'utf8'));
        if (backup.schema === 1 && backup.checksum === digest && checksum(backup.record) === digest) return state;
      } catch {}
      await atomicJson(this.backupFile(id), { schema: 1, record: state.record, checksum: digest });
      return state;
    });
  }
  decorate(record) {
    if (!record) return null;
    return {
      ...record,
      takes: (record.takes || []).map(take => ({ ...take, url: `/api/sources/${record.id}/takes/${take.id}/audio` })),
      versions: (record.versions || []).map(version => ({ ...version, url: `/api/sources/${record.id}/versions/${version.id}/audio` }))
    };
  }
  async read(id) { const state = await this.readState(id); return state.record ? { ...this.decorate(state.record), recovered: state.recovered } : null; }
  async restore(id, expectedRevision) {
    return this.serialize(id, async () => {
      const state = await this.readState(id); const current = state.record;
      if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (current.revision !== expectedRevision) throw failure('Nguồn nhạc đã thay đổi. Hãy tải lại trước khi khôi phục.', 409, this.decorate(current));
      if (!state.recovered) return this.read(id);
      const damaged = path.join(this.folder(id), 'source.damaged.json');
      await guardWorkspacePath(this.dataRoot, damaged);
      try { await copyFile(this.sourceFile(id), damaged); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await this.writeRecord({ ...current, revision: current.revision + 1, updatedAt: new Date().toISOString() });
      return this.read(id);
    });
  }
  async list() {
    await mkdir(this.root, { recursive: true });
    const sources = []; const warnings = [];
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
      try {
        const state = await this.ensureRecoverySnapshot(entry.name); const record = state.record;
        if (!record) { warnings.push({ id: entry.name, message: 'Thiếu metadata bộ take; các file trong thư mục vẫn được giữ nguyên.' }); continue; }
        const summary = await this.summary(entry.name);
        sources.push({ id: record.id, title: record.title, artist: record.artist, takeCount: record.takes.length, versionCount: record.versions.length, approvedVersionId: record.approvedVersionId || null, updatedAt: record.updatedAt, size: summary.size, recovered: state.recovered });
      } catch (error) { warnings.push({ id: entry.name, message: error.message }); }
    }
    sources.sort((first, second) => new Date(second.updatedAt).getTime() - new Date(first.updatedAt).getTime());
    return { sources, warnings };
  }
  async create({ title, artist = '', prompt = '', notes = '' } = {}) {
    const normalizedTitle = text(title, 120).trim();
    if (!normalizedTitle) throw failure('Tên bài không được để trống.');
    const id = randomUUID(); const now = new Date().toISOString();
    const record = { schema: 1, id, revision: 1, title: normalizedTitle, artist: text(artist, 2000), prompt: text(prompt, 2000), notes: text(notes, 2000), createdAt: now, updatedAt: now, keptTakeId: null, approvedVersionId: null, referenceProfileId: null, takes: [], versions: [], reports: [] };
    await mkdir(this.folder(id), { recursive: true }); await this.writeRecord(record);
    return this.read(id);
  }
  async save(id, patch = {}, expectedRevision) {
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (expectedRevision !== undefined && expectedRevision !== null && current.revision !== expectedRevision) throw failure('Nguồn nhạc đã thay đổi ở phiên khác. Hãy tải lại rồi thử lại.', 409, this.decorate(current));
      const next = { ...current };
      if (patch.title !== undefined) { const title = text(patch.title, 120).trim(); if (!title) throw failure('Tên bài không được để trống.'); next.title = title; }
      for (const key of ['artist', 'prompt', 'notes']) if (patch[key] !== undefined) next[key] = text(patch[key], 2000);
      if (patch.keptTakeId !== undefined) { if (patch.keptTakeId !== null && !current.takes.some(take => take.id === patch.keptTakeId)) throw failure('Take được giữ không tồn tại.'); next.keptTakeId = patch.keptTakeId; }
      if (patch.approvedVersionId !== undefined) { if (patch.approvedVersionId !== null && !current.versions.some(version => version.id === patch.approvedVersionId)) throw failure('Version được duyệt không tồn tại.'); next.approvedVersionId = patch.approvedVersionId; }
      if (patch.referenceProfileId !== undefined) next.referenceProfileId = patch.referenceProfileId === null ? null : next.referenceProfileId;
      next.revision = current.revision + 1; next.updatedAt = new Date().toISOString();
      return this.commit(next);
    });
  }
  async delete(id, expectedRevision) {
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (!expectedRevision || current.revision !== expectedRevision) throw failure('Nguồn nhạc đã thay đổi ở phiên khác. Hãy tải lại rồi thử xóa.', 409, this.decorate(current));
      this.assertSettled(id);
      if (this.journal) {
        const cleaned = await this.journal.retireDirectory(this.folder(id), 'source');
        return { deleted: true, id, ...(!cleaned ? { cleanupPending: true } : {}) };
      }
      await rm(this.folder(id), { recursive: true, force: true }); return { deleted: true, id };
    });
  }
  async allocateTake(id, ext) {
    const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
    if (current.takes.length >= 8) throw failure('Mỗi bộ take tối đa 8 file.');
    if (!/^\.(mp3|wav|m4a|flac|ogg|aac|webm)$/.test(ext)) throw failure('Định dạng âm thanh không được hỗ trợ.');
    const takeId = randomUUID(); const relative = `takes/${takeId}${ext}`;
    return { takeId, relativeFile: relative, path: path.join(this.folder(id), relative) };
  }
  async addTake(id, take, staging = {}) {
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (current.takes.length >= 8) throw failure('Mỗi bộ take tối đa 8 file.');
      if (!take || !UUID.test(take.id) || !/^takes\/[a-f0-9-]{36}\.(mp3|wav|m4a|flac|ogg|aac|webm)$/.test(take.file)) throw failure('Metadata take không hợp lệ.');
      if (current.takes.some(item => item.id === take.id)) throw failure('Take đã tồn tại.');
      const next = { ...current, takes: [...current.takes, take], revision: current.revision + 1, updatedAt: new Date().toISOString() };
      const filename = this.takePath(id, take);
      return this.commit(next, { assets: [filename], assetHashes: { [filename]: take.sha256 },
        rollback: [filename, ...(staging.rollback ?? [])], stage: staging.stage,
        event: { operation: 'take-import', takeId: take.id, inputRevision: current.revision, sha256: take.sha256 } });
    });
  }
  async patchTake(id, takeId, patch = {}, expectedRevision) {
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (expectedRevision !== undefined && expectedRevision !== null && current.revision !== expectedRevision) throw failure('Nguồn nhạc đã thay đổi ở phiên khác.', 409, this.decorate(current));
      const index = current.takes.findIndex(take => take.id === takeId); if (index < 0) throw failure('Không tìm thấy take.', 404);
      const take = { ...current.takes[index] };
      if (patch.name !== undefined) take.name = text(patch.name, 200) || take.name;
      if (patch.duration !== undefined) { const duration = Number(patch.duration); if (!Number.isFinite(duration) || duration <= 0) throw failure('Thời lượng take không hợp lệ.'); take.duration = duration; }
      if (patch.rejected !== undefined) take.rejected = patch.rejected === true;
      const takes = [...current.takes]; takes[index] = take;
      const next = { ...current, takes, revision: current.revision + 1, updatedAt: new Date().toISOString() };
      return this.commit(next);
    });
  }
  async deleteTake(id, takeId, expectedRevision) {
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (!expectedRevision || current.revision !== expectedRevision) throw failure('Nguồn nhạc đã thay đổi ở phiên khác.', 409, this.decorate(current));
      const take = current.takes.find(item => item.id === takeId); if (!take) throw failure('Không tìm thấy take.', 404);
      const versionIds = new Set(current.versions.filter(version => version.takeId === takeId).map(version => version.id));
      const removedReports = current.reports.filter(report => (report.targetType === 'take' && report.targetId === takeId) || (report.targetType === 'version' && versionIds.has(report.targetId)));
      const next = { ...current, takes: current.takes.filter(item => item.id !== takeId), versions: current.versions.filter(version => version.takeId !== takeId), reports: current.reports.filter(report => !removedReports.includes(report)), revision: current.revision + 1, updatedAt: new Date().toISOString() };
      if (next.keptTakeId === takeId) next.keptTakeId = null;
      if (versionIds.has(next.approvedVersionId)) next.approvedVersionId = null;
      if (this.journal) return this.commit(next, { retire: [this.takePath(id, take),
        ...current.versions.filter(item => item.takeId === takeId).map(item => this.versionPath(id, item)),
        ...removedReports.map(report => this.reportPath(id, report.id))],
        event: { operation: 'take-delete', actor: 'local-ui', inputRevision: current.revision, takeId } });
      if (!await this.writeRecord(next)) return { ...this.decorate(next), backupPending: true };
      await rm(this.takePath(id, take), { force: true });
      for (const version of current.versions.filter(item => item.takeId === takeId)) await rm(this.versionPath(id, version), { force: true });
      for (const report of removedReports) await rm(this.reportPath(id, report.id), { force: true });
      return this.decorate(next);
    });
  }
  async allocateVersion(id) {
    const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
    const versionId = randomUUID(); const relative = `versions/${versionId}.wav`;
    return { versionId, relativeFile: relative, path: path.join(this.folder(id), relative) };
  }
  async addVersion(id, version, expectedRevision, staging = {}) {
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw failure('Source revision conflict.', 409);
      }
      if (!version || !UUID.test(version.id) || !/^versions\/[a-f0-9-]{36}\.wav$/.test(version.file)) throw failure('Metadata version không hợp lệ.');
      if (!current.takes.some(take => take.id === version.takeId)) throw failure('Take gốc của version không tồn tại.');
      const steps = normalizeSteps(version.steps);
      const next = { ...current, versions: [...current.versions, { ...version, steps }], revision: current.revision + 1, updatedAt: new Date().toISOString() };
      const filename = this.versionPath(id, version);
      return this.commit(next, { assets: [filename], assetHashes: { [filename]: version.provenance?.outputSha256 },
        rollback: [filename, ...(staging.rollback ?? [])], stage: staging.stage, event: { operation: 'render-version',
        takeId: version.takeId, versionId: version.id, inputRevision: current.revision, steps, ...version.provenance } });
    });
  }
  async deleteVersion(id, versionId, expectedRevision) {
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (!expectedRevision || current.revision !== expectedRevision) throw failure('Nguồn nhạc đã thay đổi ở phiên khác.', 409, this.decorate(current));
      const version = current.versions.find(item => item.id === versionId); if (!version) throw failure('Không tìm thấy version.', 404);
      const removedReports = current.reports.filter(report => report.targetType === 'version' && report.targetId === versionId);
      const next = { ...current, versions: current.versions.filter(item => item.id !== versionId), reports: current.reports.filter(report => !removedReports.includes(report)), revision: current.revision + 1, updatedAt: new Date().toISOString() };
      if (next.approvedVersionId === versionId) next.approvedVersionId = null;
      if (this.journal) return this.commit(next, { retire: [this.versionPath(id, version),
        ...removedReports.map(report => this.reportPath(id, report.id))],
        event: { operation: 'version-delete', actor: 'local-ui', inputRevision: current.revision, versionId } });
      if (!await this.writeRecord(next)) return { ...this.decorate(next), backupPending: true };
      await rm(this.versionPath(id, version), { force: true });
      for (const report of removedReports) await rm(this.reportPath(id, report.id), { force: true });
      return this.decorate(next);
    });
  }
  async approve(id, versionId, approved = true, expectedRevision) {
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (expectedRevision !== undefined && expectedRevision !== null && current.revision !== expectedRevision) throw failure('Nguồn nhạc đã thay đổi ở phiên khác.', 409, this.decorate(current));
      if (approved && !current.versions.some(version => version.id === versionId)) throw failure('Không tìm thấy version để duyệt.', 404);
      const next = { ...current, approvedVersionId: approved ? versionId : null, revision: current.revision + 1, updatedAt: new Date().toISOString() };
      const version = approved ? current.versions.find(item => item.id === versionId) : null;
      const filename = version ? this.versionPath(id, version) : null;
      return this.commit(next, { assets: filename ? [filename] : [], assetHashes: filename ? { [filename]: version.provenance?.outputSha256 } : {},
        event: { operation: 'manual-approval', actor: 'local-ui',
        versionId, approved, inputRevision: current.revision } });
    });
  }
  async addReport(id, fullReport, targetType, targetId, expectedRevision) {
    if (!['take', 'version'].includes(targetType) || !UUID.test(targetId)) throw failure('Đối tượng report không hợp lệ.');
    return this.serialize(id, async () => {
      const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
      if (expectedRevision !== undefined && current.revision !== expectedRevision) throw failure('Source revision conflict.', 409);
      if (targetType === 'take' && !current.takes.some(take => take.id === targetId)) throw failure('Take cần đo không tồn tại.', 404);
      if (targetType === 'version' && !current.versions.some(version => version.id === targetId)) throw failure('Version cần đo không tồn tại.', 404);
      const reportId = randomUUID(); const createdAt = new Date().toISOString();
      const stored = { schema: 1, id: reportId, targetType, targetId, createdAt, report: fullReport };
      await mkdir(path.join(this.folder(id), 'reports'), { recursive: true });
      const filename = this.reportPath(id, reportId);
      await guardWorkspacePath(this.dataRoot, filename);
      if (!this.journal) await atomicJson(filename, stored);
      const metrics = fullReport?.metrics || {};
      const summary = { lufs: metrics.lufs ?? null, truePeakDb: metrics.truePeakDb ?? metrics.truePeak ?? null, crestDb: metrics.crestDb ?? null, warnings: Array.isArray(fullReport?.warnings) ? fullReport.warnings.length : 0, danger: Array.isArray(fullReport?.warnings) ? fullReport.warnings.filter(item => item.level === 'danger').length : 0, clippingPercent: metrics.clippingPercent ?? null };
      const report = { id: reportId, targetType, targetId, createdAt, summary };
      const takes = current.takes.map(take => take.id === targetId && targetType === 'take' ? { ...take, lufs: summary.lufs, truePeakDb: summary.truePeakDb } : take);
      const next = { ...current, takes, reports: [...current.reports, report], revision: current.revision + 1, updatedAt: new Date().toISOString() };
      let committed;
      try { committed = await this.commit(next, { assets: [filename], rollback: [filename], stage: () => atomicJson(filename, stored),
        event: { operation: 'audio-analysis-report', jobId: fullReport.jobId, targetType, targetId, reportId,
          inputRevision: current.revision } }); }
      catch (error) { if (!error.preserveAssets) await rm(filename, { force: true }).catch(() => {}); throw error; }
      return { report: committed, reportId, summary };
    });
  }
  async readReport(id, reportId) {
    const filename = this.reportPath(id, reportId);
    await guardWorkspacePath(this.dataRoot, filename);
    return JSON.parse(await readFile(filename, 'utf8'));
  }
  async summary(id) {
    const current = await this.raw(id); if (!current) throw failure('Không tìm thấy Nguồn nhạc.', 404);
    const bytes = await folderBytes(this.folder(id));
    return { size: bytes, takeCount: current.takes.length, versionCount: current.versions.length, reportCount: current.reports.length, approvedVersionId: current.approvedVersionId || null };
  }
}

async function folderBytes(folder) {
  let bytes = 0;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const child = path.join(folder, entry.name);
    if (entry.isDirectory()) bytes += await folderBytes(child);
    else try { bytes += (await stat(child)).size; } catch {}
  }
  return bytes;
}
