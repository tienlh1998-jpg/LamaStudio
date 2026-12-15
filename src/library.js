import { api } from './workflow.js';
import { validateProject, makeId, projectFingerprint, draftKey, recoveredDraftBase, saveDraft } from './store.js';

const stateKey = 'luma-disk-sync-v1';
const clone = value => JSON.parse(JSON.stringify(value));
async function contentHash(project) { const bytes = new TextEncoder().encode(projectFingerprint(project)); return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join(''); }

export class ProjectLibrary {
  constructor(callbacks = {}) {
    this.callbacks = callbacks; this.states = new Map(); this.pending = new Map(); this.running = null; this.timer = null; this.notices = [];
    try { for (const entry of JSON.parse(localStorage.getItem(stateKey) || '[]')) if (entry?.id) this.states.set(entry.id, entry); } catch {}
    window.addEventListener('online', () => this.flush().catch(() => {}));
  }
  remember() {
    try { localStorage.setItem(stateKey, JSON.stringify([...this.states.values()].map(({ id, revision, savedHash, dirty, savedAt }) => ({ id, revision, savedHash, dirty, savedAt })))); } catch {}
  }
  status(id, message, kind = 'saved') { this.callbacks.status?.(id, message, kind); }
  async acknowledge(record) {
    const id = record.project.id; const state = { id, revision: record.revision, savedHash: await contentHash(record.project), dirty: false, savedAt: record.savedAt, record };
    this.states.set(id, state); this.remember(); return state;
  }
  async clearMatchingDraft(project) {
    try {
      const raw = localStorage.getItem(draftKey); const draft = JSON.parse(raw || 'null');
      if (draft?.project?.id === project.id && await contentHash(draft.project) === await contentHash(project) && localStorage.getItem(draftKey) === raw) localStorage.removeItem(draftKey);
    } catch {}
  }
  async initialize(cached) {
    let listing;
    try { listing = await api('/api/projects', { signal: AbortSignal.timeout(4000) }); }
    catch { this.notices.push('Chưa kết nối được kho trên ổ đĩa. Bản trên trình duyệt vẫn được giữ và sẽ thử lưu lại.'); for (const project of cached) this.enqueue(project); return cached; }
    const merged = new Map(); const local = new Map(cached.map(project => [project.id, project]));
    for (const record of listing.projects) {
      const remote = validateProject(record.project); const candidate = local.get(remote.id); local.delete(remote.id); const draftBase = recoveredDraftBase(remote.id); const known = draftBase || this.states.get(remote.id);
      if (!candidate) { await this.acknowledge(record); merged.set(remote.id, remote); }
      else {
        const localHash = await contentHash(candidate); const remoteHash = await contentHash(remote);
        if (localHash === remoteHash) { await this.acknowledge(record); await this.clearMatchingDraft(remote); merged.set(remote.id, remote); }
        else if (record.recovered || (draftBase && draftBase.revision === record.revision)) {
          await this.acknowledge(record); merged.set(candidate.id, candidate); this.enqueue(candidate);
        } else if (known && !known.dirty && known.savedHash === localHash) { await this.acknowledge(record); merged.set(remote.id, remote); }
        else {
          const copy = { ...candidate, id: makeId(), title: `${candidate.title} (bản cục bộ)`.slice(0, 200), updatedAt: Date.now() };
          try { const raw = localStorage.getItem(draftKey); const draft = JSON.parse(raw || 'null'); if (draft?.project?.id === candidate.id && await contentHash(draft.project) === localHash && localStorage.getItem(draftKey) === raw) saveDraft(copy, { revision: null, savedHash: null }); } catch {}
          await this.acknowledge(record); merged.set(remote.id, remote); merged.set(copy.id, copy); this.enqueue(copy);
          this.notices.push('Có thay đổi ở nhiều phiên: bản trên ổ đĩa và bản cục bộ được giữ thành hai dự án riêng.');
        }
      }
      if (record.recovered) { this.notices.push('Đã khôi phục một tệp dự án từ bản dự phòng hợp lệ.'); this.enqueue(merged.get(remote.id)); }
    }
    for (const project of local.values()) { merged.set(project.id, project); this.enqueue(project); }
    if (listing.warnings?.length) this.notices.push('Một số tệp dự án cần kiểm tra; các dự án đọc được vẫn được mở bình thường.');
    return [...merged.values()].sort((first, second) => second.updatedAt - first.updatedAt);
  }
  enqueue(owner, reason = 'auto') {
    const previous = this.pending.get(owner.id); const state = this.states.get(owner.id) || { id: owner.id, revision: null, savedHash: null };
    state.dirty = true; this.states.set(owner.id, state); this.remember();
    this.pending.set(owner.id, { owner, snapshot: clone(owner), reason: previous?.reason === 'manual' ? 'manual' : reason });
    this.status(owner.id, 'Đã giữ bản trình duyệt · chờ ghi ổ đĩa', 'pending');
    clearTimeout(this.timer); this.timer = setTimeout(() => this.flush().catch(() => {}), 650);
  }
  flush() {
    if (this.running) return this.running;
    clearTimeout(this.timer);
    this.running = this.drain().finally(() => { this.running = null; }); return this.running;
  }
  async drain() {
    while (this.pending.size) {
      const [id, item] = this.pending.entries().next().value; this.pending.delete(id);
      const state = this.states.get(id); this.status(id, 'Đang ghi dự án lên ổ đĩa…', 'pending');
      try {
        const record = await api('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: item.snapshot, expectedRevision: state?.revision || null, reason: item.reason }) });
        const next = await this.acknowledge(record);
        if (this.pending.has(id)) { next.dirty = true; this.remember(); }
        else {
          await this.clearMatchingDraft(record.project);
          if (!this.pending.has(id)) this.status(id, record.backupPending ? 'Đã lưu · bản dự phòng cần kiểm tra' : 'Đã lưu trên ổ đĩa', record.backupPending ? 'pending' : 'saved');
        }
      } catch (error) {
        if (error.status === 409) {
          this.pending.delete(id);
          if (error.current) await this.acknowledge(error.current); else this.states.delete(id);
          const copy = this.callbacks.conflict?.(item.owner, error.current);
          if (copy) { this.enqueue(copy, 'manual'); continue; }
        }
        if (!this.pending.has(id)) this.pending.set(id, item);
        this.status(id, 'Đã giữ bản trình duyệt · chưa ghi được ổ đĩa', 'offline');
        this.remember(); clearTimeout(this.timer); this.timer = setTimeout(() => this.flush().catch(() => {}), 10000); throw error;
      }
    }
  }
  async saveNow(project) { this.enqueue(project, 'manual'); await this.flush(); return this.states.get(project.id)?.record; }
  async deleteProject(project) {
    // A failed pending save must not block deleting a project that only exists
    // in the browser; the delete call below still removes the disk copy if any.
    await this.flush().catch(() => {});
    const id = project.id; const state = this.states.get(id);
    try {
      await api(`/api/projects/${id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: state?.revision || null }) });
    } catch (error) {
      // A project can live only in the browser (never written to disk, or a
      // different data folder is configured). There is nothing left to delete
      // on disk, so let the local cleanup below finish.
      if (error.status !== 404) throw error;
    }
    this.pending.delete(id); this.states.delete(id); this.remember();
    try { const raw = localStorage.getItem(draftKey); const draft = JSON.parse(raw || 'null'); if (draft?.project?.id === id) localStorage.removeItem(draftKey); } catch {}
    return true;
  }
  revision(id) { return this.states.get(id)?.revision || null; }
  state(id) { return this.states.get(id); }
}
