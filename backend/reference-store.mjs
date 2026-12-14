import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { atomicJson } from './project-store.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const failure = (message, status = 400) => Object.assign(new Error(message), { status });

export class ReferenceStore {
  constructor(dataRoot) { this.root = path.join(dataRoot, 'references'); }
  file(id) { if (!UUID.test(id)) throw failure('Mã reference profile không hợp lệ.'); return path.join(this.root, `${id}.json`); }
  async read(id) { try { return JSON.parse(await readFile(this.file(id), 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw failure('Reference profile bị lỗi.', 422); } }
  async list() {
    await mkdir(this.root, { recursive: true }); const profiles = [];
    for (const name of await readdir(this.root)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      try { const value = JSON.parse(await readFile(path.join(this.root, name), 'utf8')); if (value?.schema === 1) profiles.push({ ...value, audioStored: false }); } catch {}
    }
    profiles.sort((first, second) => new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime());
    return { profiles };
  }
  async create(value) {
    const id = randomUUID(); const createdAt = new Date().toISOString();
    const profile = { schema: 1, id, name: String(value.name || 'Reference').slice(0, 120), createdAt, lufs: value.lufs ?? null, lra: value.lra ?? null, truePeakDb: value.truePeakDb ?? null, crestDb: value.crestDb ?? null, stereoCorrelation: value.stereoCorrelation ?? null, bands: Array.isArray(value.bands) ? value.bands.slice(0, 64) : [], tiltDbPerOct: value.tiltDbPerOct ?? null, sources: Array.isArray(value.sources) ? value.sources.slice(0, 3).map(item => ({ name: String(item.name || '').slice(0, 200) })) : [] };
    await mkdir(this.root, { recursive: true }); await atomicJson(this.file(id), profile); return profile;
  }
  async delete(id) {
    const profile = await this.read(id); if (!profile) throw failure('Không tìm thấy reference profile.', 404);
    await rm(this.file(id), { force: true }); return { deleted: true, id };
  }
}
