import { mkdir, readFile, readdir, rm, open } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { validateProject, validId, projectFingerprint } from '../src/store.js';
import { atomicJson } from './transaction-journal.mjs';
import { guardWorkspacePath } from './mcp-service.mjs';
export { atomicJson } from './transaction-journal.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
export async function syncFile(filename) {
  const handle = await open(filename, 'r+');
  try { await handle.sync(); }
  finally { await handle.close(); }
}
function failure(message, status = 400, current) { return Object.assign(new Error(message), { status, current }); }

export function projectAssetIds(project) {
  return new Set([project.audioAsset, project.alignmentVocalAsset, project.backgroundAsset, project.backgroundAudioAsset,
    project.overlay?.asset, ...(project.backgroundSlides ?? []).map(slide => slide.asset)].filter(Boolean));
}

export class ProjectStore {
  constructor(dataRoot, configRoot, journal) { this.dataRoot = dataRoot; this.root = path.join(dataRoot, 'projects'); this.mediaRoot = path.join(dataRoot, 'media'); this.settingsFile = path.join(configRoot, 'settings.json'); this.queues = new Map(); this.journal = journal; }
  folder(id) { if (!validId(id)) throw failure('Mã dự án không hợp lệ.'); return path.join(this.root, id); }
  async settings() {
    const defaults = { computeProvider: 'auto', backupLimit: 20 };
    try { const saved = JSON.parse(await readFile(this.settingsFile, 'utf8')); return { computeProvider: ['auto', 'dml', 'cpu'].includes(saved.computeProvider) ? saved.computeProvider : 'auto', backupLimit: Number.isInteger(saved.backupLimit) ? Math.max(5, Math.min(50, saved.backupLimit)) : 20 }; } catch { return defaults; }
  }
  async saveSettings(value) {
    const current = await this.settings();
    if (value.computeProvider !== undefined) { if (!['auto', 'dml', 'cpu'].includes(value.computeProvider)) throw failure('Bộ xử lý không hợp lệ.'); current.computeProvider = value.computeProvider; }
    if (value.backupLimit !== undefined) { if (![5, 10, 20, 50].includes(value.backupLimit)) throw failure('Số bản dự phòng phải là 5, 10, 20 hoặc 50.'); current.backupLimit = value.backupLimit; }
    await atomicJson(this.settingsFile, current); return current;
  }
  async envelope(filename) {
    const value = JSON.parse(await readFile(filename, 'utf8'));
    if (value.schema !== 1 || !validId(value.revision) || !value.project || digest(JSON.stringify(value.project)) !== value.checksum) throw failure('Bản lưu không toàn vẹn.');
    value.project = validateProject(value.project); return value;
  }
  async backupNames(id) {
    try { return (await readdir(path.join(this.folder(id), 'backups'))).filter(name => /^\d{13}-[a-f0-9-]{36}\.json$/.test(name)).sort().reverse(); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  async read(id) {
    let missing = false;
    try { return { ...await this.envelope(path.join(this.folder(id), 'current.json')), recovered: false }; }
    catch (error) { missing = error.code === 'ENOENT'; }
    for (const name of await this.backupNames(id)) {
      try { return { ...await this.envelope(path.join(this.folder(id), 'backups', name)), recovered: true }; } catch {}
    }
    if (missing) return null;
    throw failure('Tệp dự án bị lỗi và chưa tìm thấy bản dự phòng hợp lệ. Hãy nhập bản JSON hoặc gói .luma đã lưu.', 422);
  }
  async list() {
    await mkdir(this.root, { recursive: true }); const projects = []; const warnings = [];
    for (const entry of await readdir(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !validId(entry.name)) continue;
      try { const record = await this.read(entry.name); if (record) projects.push(record); } catch { warnings.push(entry.name); }
    }
    projects.sort((first, second) => second.project.updatedAt - first.project.updatedAt); return { projects, warnings };
  }
  serialize(id, action) {
    const previous = this.queues.get(id) || Promise.resolve();
    const pending = previous.catch(() => {}).then(action); this.queues.set(id, pending);
    pending.finally(() => { if (this.queues.get(id) === pending) this.queues.delete(id); }).catch(() => {}); return pending;
  }
  save(project, expectedRevision, reason = 'auto', staging = {}) {
    const normalized = validateProject(project);
    return this.serialize(normalized.id, () => this.saveInternal(normalized, expectedRevision, reason, staging));
  }
  async makeBackup(id, record, reason) {
    const filename = `${String(record.savedAt).padStart(13, '0')}-${record.revision}.json`;
    await atomicJson(path.join(this.folder(id), 'backups', filename), { ...record, reason });
    const settings = await this.settings(); const names = await this.backupNames(id);
    for (const name of names.slice(settings.backupLimit)) await rm(path.join(this.folder(id), 'backups', name));
  }
  async saveInternal(project, expectedRevision, reason, staging = {}) {
    const current = await this.read(project.id);
    if (current && current.revision !== expectedRevision) throw failure('Dự án đã được thay đổi ở phiên khác. Bản chỉnh sửa này sẽ được giữ thành bản riêng.', 409, current);
    if (!current && expectedRevision) throw failure('Bản lưu gốc không còn ở kho này. Cần giữ thành một dự án mới.', 409);
    const same = current && projectFingerprint(current.project) === projectFingerprint(project);
    const backups = current ? await this.backupNames(project.id) : [];
    if (current && (reason !== 'auto' || !backups.length || Date.now() - Number(backups[0].slice(0, 13)) >= 15000)) await this.makeBackup(project.id, current, reason);
    if (same && !current.recovered) return current;
    const record = { schema: 1, revision: randomUUID(), savedAt: Date.now(), reason, project: { ...project, updatedAt: project.updatedAt || Date.now() } };
    record.checksum = digest(JSON.stringify(record.project));
    const primary = path.join(this.folder(project.id), 'current.json');
    if (this.journal) {
      const backup = reason === 'auto' ? undefined : path.join(this.folder(project.id), 'backups',
        `${String(record.savedAt).padStart(13, '0')}-${record.revision}.json`);
      const assets = staging.assets ?? [];
      if (!staging.stage) {
        const previous = current && reason !== 'restore' ? projectAssetIds(current.project) : new Set();
        for (const id of projectAssetIds(project)) {
          if (previous.has(id)) continue;
          const metadata = path.join(this.mediaRoot, `${id}.json`);
          await guardWorkspacePath(this.dataRoot, metadata);
          const item = await readFile(metadata, 'utf8').then(JSON.parse).catch(error => {
            if (error.code === 'ENOENT') throw failure('Media dự án không còn trong workspace.', 409);
            throw error;
          });
          if (item.id !== id || item.temporary) throw failure('Media tạm không thể lưu vào dự án.', 409);
          assets.push(metadata, path.join(this.mediaRoot, `${id}.bin`));
        }
      }
      const outcome = await this.journal.publish({ primary, value: record, backup, snapshot: record,
        assets, rollback: staging.rollback, stage: staging.stage,
        expectedRevision: current?.recovered ? undefined : current?.revision,
        event: { operation: 'project-save', projectId: project.id, inputRevision: expectedRevision, outputRevision: record.revision, reason } });
      return { ...record, recovered: false, ...(outcome.pending ? { backupPending: true } : {}) };
    }
    await atomicJson(primary, record);
    let backupPending = false;
    if (reason !== 'auto') {
      try { await this.makeBackup(project.id, record, reason); }
      catch (error) {
        backupPending = true;
        console.error('Project committed; recovery snapshot refresh failed:', project.id, error.code);
      }
    }
    return { ...record, recovered: false, ...(backupPending ? { backupPending } : {}) };
  }
  async backups(id) {
    const results = [];
    for (const name of await this.backupNames(id)) {
      try { const record = await this.envelope(path.join(this.folder(id), 'backups', name)); results.push({ revision: record.revision, savedAt: record.savedAt, title: record.project.title, reason: record.reason || 'auto', lines: record.project.lines.length }); } catch {}
    }
    return results;
  }
  restore(id, revision, expectedRevision) {
    if (!validId(revision)) throw failure('Mã bản dự phòng không hợp lệ.');
    return this.serialize(id, async () => {
      const name = (await this.backupNames(id)).find(name => name.endsWith(`-${revision}.json`));
      if (!name) throw failure('Không tìm thấy bản dự phòng.');
      const record = await this.envelope(path.join(this.folder(id), 'backups', name));
      return this.saveInternal({ ...record.project, id, updatedAt: Date.now() }, expectedRevision, 'restore');
    });
  }
  delete(id, expectedRevision) {
    return this.serialize(id, async () => {
      const current = await this.read(id);
      if (!current) throw failure('Không tìm thấy dự án.', 404);
      if (!expectedRevision || current.revision !== expectedRevision) throw failure('Dự án đã thay đổi ở phiên khác. Hãy tải lại danh sách rồi thử xóa lại.', 409, current);
      if (this.journal) {
        if (this.journal.isPending(path.join(this.folder(id), 'current.json'))) throw failure('Dự án đang chờ hoàn tất transaction.', 503);
        const cleaned = await this.journal.retireDirectory(this.folder(id), 'project');
        return { deleted: true, id, ...(!cleaned ? { cleanupPending: true } : {}) };
      }
      await rm(this.folder(id), { recursive: true, force: true });
      return { deleted: true, id };
    });
  }
}
