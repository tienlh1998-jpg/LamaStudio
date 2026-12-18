import { modelCapability } from './model-capability.js';
import { effectLabel, effectPresetKey, showEffectChain } from './effect-chain.js';
import { api, uploadMedia, performJob } from './workflow.js';
import { icon, escape, time, storageSize } from './ui-format.js';

const labelDate = value => { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; };
function stepLabel(step) {
  let label = effectLabel(step.type);
  if (step.type === 'deharsh' && step.mode === 'whistle') label = `Giảm rít ${step.frequency} Hz`;
  if (Number.isFinite(step.strength)) label += ` · ${Math.round(step.strength * 100)}%`;
  if (step.type === 'loudnorm') label += ` · ${step.targetLufs} LUFS / ${step.truePeak} dBTP`;
  if (step.region) label += ` · ${step.region.start}–${step.region.end} s`;
  if (step.enabled === false) label += ' · Tắt';
  return label;
}
const lufsFor = item => Number.isFinite(item?.lufs) ? item.lufs : Number.isFinite(item?.metrics?.lufs) ? item.metrics.lufs : null;
const targetLufs = -14;

function shell(sidebar, content) { return `${sidebar}<main class="dashboard sources-page">${content}</main>`; }
function referenceResultHtml(result) {
  const bands = result.bands || []; const metrics = result.metrics || {};
  const metric = (label, value, unit = '') => `<div class="source-reference-metric"><span>${label}</span><strong>${Number.isFinite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(2)}${unit}` : '—'}</strong></div>`;
  return `<div class="source-reference-result"><div class="source-reference-metrics">${metric('LUFS', metrics.lufs)}${metric('True peak', metrics.truePeakDb, ' dB')}${metric('Crest', metrics.crestDb, ' dB')}${metric('Stereo', metrics.stereoCorrelation)}</div><div class="source-reference-bands">${bands.map(band => { const level = !Number.isFinite(band.delta) ? 'unknown' : Math.abs(band.delta) < 2 ? 'good' : Math.abs(band.delta) < 4 ? 'warn' : 'bad'; return `<div class="source-band ${level}"><span>${band.center >= 1000 ? `${(band.center / 1000).toFixed(1)}k` : Math.round(band.center)}</span><strong>${Number.isFinite(band.delta) ? `${band.delta > 0 ? '+' : ''}${band.delta.toFixed(1)}` : '—'}</strong></div>`; }).join('')}</div><p class="muted small-text">Delta band: xanh &lt;2 dB, vàng 2–4 dB, đỏ &gt;4 dB. Đây là so sánh curve DSP, không phải kết luận thẩm mỹ.</p></div>`;
}

function vocalQcHtml(result) {
  const metrics = result.metrics || {}; const flags = result.flags || [];
  return `<div class="source-vocal-metrics"><div><span>Sibilance median</span><strong>${Number.isFinite(metrics.sibilanceMedianDb) ? `${metrics.sibilanceMedianDb.toFixed(1)} dB` : '—'}</strong></div><div><span>Sibilance max</span><strong>${Number.isFinite(metrics.sibilanceMaxDb) ? `${metrics.sibilanceMaxDb.toFixed(1)} dB` : '—'}</strong></div><div><span>Pitch median</span><strong>${Number.isFinite(metrics.pitchMedianHz) ? `${Math.round(metrics.pitchMedianHz)} Hz` : '—'}</strong></div><div><span>Pitch jitter</span><strong>${Number.isFinite(metrics.pitchJitter) ? `${Math.round(metrics.pitchJitter * 100)}%` : '—'}</strong></div></div><div class="source-section-flags">${flags.length ? flags.map(flag => `<button class="source-section-flag ${escape(flag.severity)}" data-vocal-time="${flag.start}" title="Tua tới ${time(flag.start)}"><strong>${escape(flag.type)}</strong><span>${time(flag.start)}–${time(flag.end)}</span><small>${escape(flag.message)}</small></button>`).join('') : '<p class="muted small-text">Không có flag vocal đáng chú ý.</p>'}</div><p class="muted small-text">QC heuristic trên vocal stem Demucs; không tự sửa file và không thay thế tai nghe.</p>`;
}

function sectionHtml(result) {
  const energy = result.energy || []; const flags = result.flags || [];
  if (!energy.length) return '<p class="muted">Không có dữ liệu section.</p>';
  const levels = energy.map(item => item.rmsDb); const min = Math.min(...levels); const max = Math.max(...levels); const range = Math.max(1, max - min);
  return `<div class="source-section-bars" aria-label="Năng lượng theo thời gian">${energy.map(item => `<i style="height:${Math.max(3, (item.rmsDb - min) / range * 58 + 3)}px" title="${time(item.t)} · ${item.rmsDb} dB"></i>`).join('')}</div><div class="source-section-flags">${flags.length ? flags.map(flag => `<button class="source-section-flag ${escape(flag.severity)}" data-section-time="${flag.start}" title="Tua tới ${time(flag.start)}"><strong>${escape(flag.type)}</strong><span>${time(flag.start)}–${time(flag.end)}</span><small>${escape(flag.message)}</small></button>`).join('') : '<p class="muted small-text">Không thấy flag năng lượng đáng chú ý.</p>'}</div>`;
}

function audioDuration(file) {
  return new Promise(resolve => {
    const audio = new Audio(); const url = URL.createObjectURL(file); const done = value => { URL.revokeObjectURL(url); resolve(value); };
    audio.preload = 'metadata'; audio.onloadedmetadata = () => done(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
    audio.onerror = () => done(null); audio.src = url;
  });
}
async function uploadTake(sourceId, file, duration) {
  const response = await fetch(`/api/sources/${sourceId}/takes`, { method: 'POST', headers: { 'Content-Type': file.type || 'audio/mpeg', 'X-File-Name': encodeURIComponent(file.name), ...(duration ? { 'X-Audio-Duration': String(duration) } : {}) }, body: file });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || 'Không tải được take.');
  return value;
}

export async function renderSourcesPage(ctx) {
  let payload;
  try { payload = await api('/api/sources'); }
  catch (error) { if (!ctx.isSourceView('sources')) return; ctx.app.innerHTML = shell(ctx.sidebar, `<header class="page-header"><div class="breadcrumb">Workspace <span>/</span> Nguồn nhạc</div></header><div class="sources-empty"><h2>Chưa mở được Nguồn nhạc</h2><p>${escape(error.message)}</p></div>`); return; }
  if (!ctx.isSourceView('sources')) return;
  const sources = payload.sources || [];
  ctx.app.innerHTML = shell(ctx.sidebar, `<header class="page-header"><div class="breadcrumb">Workspace <span>/</span> Nguồn nhạc</div><div class="source-header-buttons"><button type="button" class="button quiet" data-suno-download title="Mở trang tải nhạc bên ngoài trong tab mới">Tải nhạc Suno ↗</button><button class="button quiet" data-sources-batch ${sources.length ? '' : 'disabled'}>Chạy preset theo lô</button><button class="button quiet" data-reference-manager>${icon('layers')} Hồ sơ tham chiếu</button><button class="button primary" data-sources-new>${icon('plus')} Bộ take mới</button></div></header><div class="sources-heading"><div class="eyebrow">SOURCE WORKSPACE · LOCAL</div><h1>Chọn bản nhạc<br><em>trước khi dựng hình.</em></h1><p class="muted">Gom các take Suno, nghe so sánh, đo chất lượng, xử lý và duyệt một master. File gốc không bao giờ bị ghi đè.</p></div><div class="sources-grid" id="sources-grid">${sources.length ? sources.map(source => `<article class="source-card"><div class="source-card-top"><span class="quick-icon mint">${icon('music')}</span><div><h3>${escape(source.title)}</h3><p>${escape(source.artist || 'Chưa có nghệ sĩ')}</p></div></div><div class="source-card-badges"><span class="chip">${source.takeCount} take</span><span class="chip">${source.versionCount} version</span>${source.approvedVersionId ? '<span class="chip source-master">Đã duyệt master</span>' : ''}</div><div class="source-card-meta"><span>${labelDate(source.updatedAt)}</span><span>${storageSize(source.size || 0)}</span></div><div class="source-card-actions"><button class="button primary small" data-source-open="${escape(source.id)}">Mở bộ take</button><button class="icon-button source-delete" data-source-delete="${escape(source.id)}" aria-label="Xóa ${escape(source.title)}">${icon('trash')}</button></div></article>`).join('') : `<div class="sources-empty"><span class="quick-icon mint">${icon('music')}</span><h2>Chưa có bộ take nào</h2><p>Tạo bộ take → thả 2–8 bản Suno vào → nghe so sánh → duyệt master.</p><button class="button primary" data-sources-new>${icon('plus')} Tạo bộ take đầu tiên</button></div>`}</div>`);
  const main = ctx.app.querySelector('.sources-page');
  main.querySelector('[data-suno-download]').onclick = () => window.open('https://sunodownload.io/vi/', '_blank', 'noopener,noreferrer');
  const warnings = payload.warnings || [];
  const recovered = sources.filter(source => source.recovered);
  if (warnings.length || recovered.length) main.querySelector('.sources-grid').insertAdjacentHTML('beforebegin', `<div class="source-recovery-notice" role="status">${recovered.length ? `<p>${recovered.length} bộ take đang mở bằng bản dự phòng. Mở bộ take để khôi phục metadata.</p>` : ''}${warnings.map(warning => `<p><strong>Bộ take ${escape(warning.id.slice(0, 8))} cần kiểm tra:</strong> ${escape(warning.message)}</p>`).join('')}</div>`);
  main.addEventListener('click', async event => {
    if (event.target.closest('[data-sources-batch]')) { batchPresetDialog(ctx, sources); return; }
    const newButton = event.target.closest('[data-sources-new]');
    if (newButton) { createSourceDialog(ctx); return; }
    if (event.target.closest('[data-reference-manager]')) { referenceProfilesDialog(ctx); return; }
    const open = event.target.closest('[data-source-open]');
    if (open) { ctx.navigate('source', open.dataset.sourceOpen); return; }
    const remove = event.target.closest('[data-source-delete]');
    if (remove) {
      try {
        const record = await api(`/api/sources/${remove.dataset.sourceDelete}`);
        const dialog = ctx.modal(`<header><div><div class="eyebrow">XÓA BỘ TAKE</div><h2>Xóa “${escape(record.title)}”?</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">Toàn bộ take gốc, version và report trong bộ này sẽ bị xóa. Master đã đưa vào dự án vẫn là media riêng của dự án.</p><footer><button class="button quiet" data-close>Giữ lại</button><button class="button danger" id="confirm-source-delete">Xóa bộ take</button></footer>`);
        dialog.querySelector('#confirm-source-delete').onclick = async button => {
          button.currentTarget.disabled = true; button.currentTarget.textContent = 'Đang xóa…';
          try { await api(`/api/sources/${record.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: record.revision }) }); dialog.close(); await renderSourcesPage(ctx); ctx.toast('Đã xóa bộ take.'); }
          catch (error) { ctx.toast(error.message); button.currentTarget.disabled = false; button.currentTarget.textContent = 'Xóa bộ take'; }
        };
      } catch (error) { ctx.toast(error.message); }
    }
  });
}

function batchPresetDialog(ctx, sources) {
  let steps;
  try { steps = JSON.parse(localStorage.getItem(effectPresetKey) || 'null'); } catch {}
  if (!Array.isArray(steps) || !steps.length) { ctx.toast('Hãy lưu preset từ Chuỗi hiệu ứng trước.'); return; }
  const dialog = ctx.modal(`<header><h2>Chạy preset theo lô</h2><button class="icon-button" data-close aria-label="Đóng">×</button></header>
    <form data-batch-form><p>${steps.map(step => escape(stepLabel(step))).join(' → ')}</p>
    <p>Mỗi bộ cần đúng một take chưa loại. Tác vụ tạo version mới để nghe và duyệt riêng.</p>
    <div>${sources.map(source => `<label class="source-form-row"><input type="checkbox" name="source" value="${escape(source.id)}"> ${escape(source.title)}</label>`).join('')}</div>
    <p data-batch-status role="status"></p><button class="button primary" type="submit">Tạo version theo lô</button></form>`);
  const form = dialog.querySelector('form');
  form.onsubmit = async event => {
    event.preventDefault();
    const choices = new FormData(form).getAll('source');
    const status = dialog.querySelector('[data-batch-status]');
    if (!choices.length) { status.textContent = 'Chọn ít nhất một bộ take.'; return; }
    const controls = [...dialog.querySelectorAll('button,input')];
    controls.forEach(control => { control.disabled = true; });
    let completed = 0;
    try {
      const records = await Promise.all(choices.map(id => api(`/api/sources/${id}`)));
      const inputs = records.map(record => {
        const active = record.takes.filter(take => !take.rejected);
        if (active.length !== 1) throw new Error(`${record.title}: cần đúng một take chưa loại.`);
        return { record, take: active[0] };
      });
      for (const { record, take } of inputs) {
        const job = await performJob('source-version', {
          endpoint: `/api/sources/${record.id}/versions`, takeId: take.id, revision: record.revision, steps,
          title: `Đang xử lý ${completed + 1}/${inputs.length}: ${record.title}`
        });
        if (job?.state !== 'done') break;
        completed++;
        form.querySelector(`input[value="${record.id}"]`).checked = false;
      }
      status.textContent = `Đã tạo ${completed}/${choices.length} version.`;
    } catch (error) { status.textContent = error.message; }
    finally { controls.forEach(control => { control.disabled = false; }); }
  };
}

function createSourceDialog(ctx) {
  const dialog = ctx.modal(`<header><div><div class="eyebrow">BỘ TAKE MỚI</div><h2>Tạo bộ take</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><div class="source-form"><label class="control-label">Tên bài<input id="source-title" maxlength="120" required></label><label class="control-label">Nghệ sĩ<input id="source-artist" maxlength="2000"></label><label class="control-label">Style prompt (Suno)<textarea id="source-prompt" rows="3" maxlength="2000" placeholder="Ví dụ: dream pop, 110 bpm, vocal nữ..."></textarea></label><label class="control-label">Ghi chú<textarea id="source-notes" rows="2" maxlength="2000"></textarea></label></div><footer><button class="button quiet" data-close>Để sau</button><button class="button primary" id="create-source">Tạo bộ take</button></footer>`);
  dialog.querySelector('#create-source').onclick = async event => {
    const button = event.currentTarget; const title = dialog.querySelector('#source-title').value.trim();
    if (!title) { ctx.toast('Hãy nhập tên bài.'); return; }
    button.disabled = true; button.textContent = 'Đang tạo…';
    try { const source = await api('/api/sources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, artist: dialog.querySelector('#source-artist').value, prompt: dialog.querySelector('#source-prompt').value, notes: dialog.querySelector('#source-notes').value }) }); dialog.close(); ctx.toast('Đã tạo bộ take.'); ctx.navigate('source', source.id); }
    catch (error) { ctx.toast(error.message); button.disabled = false; button.textContent = 'Tạo bộ take'; }
  };
}

export async function openSourceSet(id, ctx) {
  let source;
  try { source = await api(`/api/sources/${id}`); }
  catch (error) { if (!ctx.isSourceView('source', id)) return; ctx.app.innerHTML = shell(ctx.sidebar, `<div class="sources-empty"><h2>Không mở được bộ take</h2><p>${escape(error.message)}</p><button class="button quiet" id="source-back-error">Quay lại</button></div>`); ctx.app.querySelector('#source-back-error').onclick = () => ctx.navigate('sources'); return; }
  if (!ctx.isSourceView('source', id)) return;
  const health = await api('/api/health').catch(() => null);
  if (!ctx.isSourceView('source', id)) return;
  const vocalCapability = modelCapability(health, 'separationModel');
  const state = { vocalQc: null, vocalQcLoading: false, sectionResult: null, sectionLoading: false, referenceProfiles: [], referenceProfileId: '', referenceResult: null, referenceLoading: false, versionAB: null, source, selectedTakeId: source.takes.find(take => !take.rejected)?.id || source.takes[0]?.id || null, tab: 'ab', report: null, reportKey: '', reportLoading: '', abA: source.takes[0]?.id || '', abB: source.takes[1]?.id || source.takes[0]?.id || '', currentItemId: '', peaks: new Map(), graph: null, playing: false, audioTime: 0 };
  const selectedTake = () => source.takes.find(take => take.id === state.selectedTakeId) || null;
  const selectedVersions = () => source.versions.filter(version => version.takeId === state.selectedTakeId).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const latestReport = (type, targetId) => [...(source.reports || [])].reverse().find(report => report.targetType === type && report.targetId === targetId) || null;
  const main = () => ctx.app.querySelector('.sources-page');

  function render() {
    if (!ctx.isSourceView('source', id)) return;
    state.source = source;
    state.graph = null; state.playing = false; state.currentItemId = ''; state.audioTime = 0;
    if (!source.takes.some(take => take.id === state.selectedTakeId)) state.selectedTakeId = source.takes.find(take => !take.rejected)?.id || source.takes[0]?.id || null;
    if (!source.takes.some(take => take.id === state.abA)) state.abA = source.takes[0]?.id || '';
    if (!source.takes.some(take => take.id === state.abB)) state.abB = source.takes[1]?.id || source.takes[0]?.id || '';
    const approved = source.versions.find(version => version.id === source.approvedVersionId);
    ctx.app.innerHTML = shell(ctx.sidebar, `<header class="source-header"><button class="icon-button" data-source-back aria-label="Quay lại Nguồn nhạc">${icon('arrow')}</button><div class="source-header-title"><div class="eyebrow">NGUỒN NHẠC</div><h1>${escape(source.title)}</h1><p>${escape(source.artist || 'Chưa có nghệ sĩ')} · ${source.takes.length} take · ${source.versions.length} version</p></div><div class="source-header-actions"><span class="chip" id="source-save-state">Revision ${source.revision}</span><button class="button quiet small" data-source-edit>${icon('settings')} Thông tin</button><button class="button quiet small" data-source-add-takes>${icon('plus')} Nhập take</button><button class="button primary small" data-source-approve ${source.versions.length ? '' : 'disabled'}>${icon('check')} ${approved ? 'Đã duyệt master' : 'Duyệt master'}</button></div></header><input type="file" id="source-take-file" accept="audio/*" multiple hidden><div class="source-layout"><aside class="source-takes"><div class="source-side-heading"><div class="eyebrow">TAKE GỐC</div><span>${source.takes.length}/8</span>${source.takes.length > 1 ? `<button type="button" class="button quiet small" data-source-rank title="Căn envelope và xếp hạng take">Xếp hạng</button>` : ''}</div><div class="source-take-list" id="source-take-list"></div><button class="button quiet full" data-source-add-takes>${icon('plus')} Thêm take</button></aside><section class="source-workspace"><div class="source-player"><div class="source-player-head"><div><div class="eyebrow">NGHE THỬ</div><strong id="source-now-playing">${selectedTake() ? escape(selectedTake().name) : 'Chưa chọn take'}</strong></div><span class="chip" id="source-player-gain">Nghe gốc · A/B cân loudness</span></div><canvas id="source-waveform" width="900" height="100" aria-label="Waveform take"></canvas><div class="source-transport"><button class="icon-button" id="source-player-toggle" aria-label="Phát">${icon('play')}</button><input type="range" id="source-seek" min="0" max="1" step="0.01" value="0" aria-label="Tua"><span id="source-clock">0:00 / 0:00</span></div><audio id="source-audio" preload="metadata" hidden></audio></div><div class="source-tabs"><button class="${state.tab === 'ab' ? 'active' : ''}" data-source-tab="ab">Nghe & So sánh</button><button class="${state.tab === 'check' ? 'active' : ''}" data-source-tab="check">Kiểm tra</button><button class="${state.tab === 'process' ? 'active' : ''}" data-source-tab="process">Xử lý & Version</button><button class="${state.tab === 'reference' ? 'active' : ''}" data-source-tab="reference">Tham chiếu</button></div><div id="source-tab-content"></div></section></div>`);
    const root = main(); renderTakeList(root); renderTab(root); bind(root);
    if (source.recovered) {
      root.querySelector('.source-header').insertAdjacentHTML('afterend', '<div class="source-recovery-notice" role="status"><p>Đang mở metadata từ bản dự phòng hợp lệ. Nhạc và version được giữ nguyên.</p><button class="button quiet small" data-source-restore>Khôi phục metadata</button></div>');
    }
    if (state.currentItemId) restorePlayer(root); else drawEmptyWave(root);
  }

  function renderTakeList(root) {
    const list = root.querySelector('#source-take-list'); if (!list) return;
    list.innerHTML = source.takes.length ? source.takes.map(take => `<div class="source-take ${take.id === state.selectedTakeId ? 'selected' : ''} ${take.rejected ? 'rejected' : ''}"><button class="source-take-select" data-source-take="${escape(take.id)}"><span class="source-take-index">${source.takes.indexOf(take) + 1}</span><span class="source-take-main"><strong>${escape(take.name)}</strong><small>${take.duration ? time(take.duration) : 'Chưa rõ thời lượng'}${take.lufs !== null && Number.isFinite(take.lufs) ? ` · ${take.lufs.toFixed(1)} LUFS` : ' · chưa đo'}</small></span><span class="source-take-badges">${take.lufs !== null && Number.isFinite(take.lufs) ? `<span class="chip">${take.lufs.toFixed(1)} LUFS</span>` : ''}${take.rejected ? '<span class="chip rejected-chip">Đã loại</span>' : ''}</span></button><div class="source-take-actions"><button class="icon-button" data-take-rename="${escape(take.id)}" title="Đổi tên take" aria-label="Đổi tên take">${icon('settings')}</button><button class="icon-button" data-take-play="${escape(take.id)}" title="Nghe take" aria-label="Nghe take">${icon('play')}</button><button class="icon-button" data-take-analyze="${escape(take.id)}" title="Đo chất lượng" aria-label="Đo chất lượng">${icon('sparkle')}</button><button class="icon-button" data-take-reject="${escape(take.id)}" title="${take.rejected ? 'Giữ lại' : 'Loại take'}" aria-label="${take.rejected ? 'Giữ lại' : 'Loại take'}">${icon('check')}</button><button class="icon-button source-delete" data-take-delete="${escape(take.id)}" title="Xóa take" aria-label="Xóa take">${icon('trash')}</button></div></div>`).join('') : '<p class="muted small-text">Chưa có take. Thêm 1–8 file Suno để bắt đầu.</p>';
  }

  function renderTab(root) {
    const panel = root.querySelector('#source-tab-content'); if (!panel) return;
    root.querySelectorAll('[data-source-tab]').forEach(button => button.classList.toggle('active', button.dataset.sourceTab === state.tab));
    const take = selectedTake();
    if (state.tab === 'ab') {
      const versionA = state.versionAB ? source.versions.find(item => item.id === state.versionAB.current) : null;
      const versionB = state.versionAB ? [...source.versions, ...source.takes].find(item => item.id === state.versionAB.previous) : null;
      if (state.versionAB && (!versionA || !versionB)) state.versionAB = null;
      panel.innerHTML = `<div class="source-tab-grid"><div class="source-note"><strong>So sánh công bằng</strong><p>Mỗi take được cân gain về ${targetLufs} LUFS khi nghe. Đây chỉ là mức nghe so sánh, không phải bản master.</p></div><div class="source-form-row"><label class="control-label">Take A<select id="source-ab-a">${source.takes.map(item => `<option value="${escape(item.id)}" ${item.id === state.abA ? 'selected' : ''}>${escape(item.name)}${Number.isFinite(item.lufs) ? ` · ${item.lufs.toFixed(1)} LUFS` : ' · chưa đo'}</option>`).join('')}</select></label><button class="button quiet" data-source-ab="a" ${source.takes.find(item => item.id === state.abA)?.lufs !== null && Number.isFinite(source.takes.find(item => item.id === state.abA)?.lufs) ? '' : 'disabled'}>${icon('play')} Nghe A</button></div><div class="source-form-row"><label class="control-label">Take B<select id="source-ab-b">${source.takes.map(item => `<option value="${escape(item.id)}" ${item.id === state.abB ? 'selected' : ''}>${escape(item.name)}${Number.isFinite(item.lufs) ? ` · ${item.lufs.toFixed(1)} LUFS` : ' · chưa đo'}</option>`).join('')}</select></label><button class="button quiet" data-source-ab="b" ${source.takes.find(item => item.id === state.abB)?.lufs !== null && Number.isFinite(source.takes.find(item => item.id === state.abB)?.lufs) ? '' : 'disabled'}>${icon('play')} Nghe B</button></div>${versionA && versionB ? `<div class="source-note"><strong>A/B version</strong><p>${escape(versionA.label)} ↔ ${escape(versionB.label || versionB.name)}</p><div class="source-form-row" style="margin-top:8px"><button class="button quiet small" data-source-version-ab-play="current">${icon('play')} Nghe version mới</button><button class="button quiet small" data-source-version-ab-play="previous">${icon('play')} Nghe bản đối chiếu</button></div></div>` : ''}<p class="muted small-text">Nghe take ở cột trái để nghe gốc ngay. Chỉ A/B cân loudness cần Đo chất lượng trước.</p></div>`;
    } else if (state.tab === 'check') {
      const summary = take ? latestReport('take', take.id) : null;
      const section = take && state.sectionResult?.target?.id === take.id ? sectionHtml(state.sectionResult) : '';
      const sectionBlock = take ? `<div class="source-section"><div class="source-section-head"><div><div class="eyebrow">SECTION REPORT</div><strong>Năng lượng theo thời gian</strong><small>Heuristic DSP · cửa sổ ${state.sectionResult?.windowSeconds || 2} giây</small></div><button class="button quiet small" data-source-section="${escape(take.id)}">${icon('sparkle')} ${state.sectionResult?.target?.id === take.id ? 'Phân tích lại' : 'Phân tích section'}</button></div>${state.sectionLoading ? '<p class="muted">Đang phân tích section…</p>' : section || '<p class="muted small-text">Tìm đoạn năng lượng phẳng, nhảy mức, kết bài đột ngột hoặc thiếu fade-out.</p>'}</div>` : '';
      const vocal = take && state.vocalQc?.target?.id === take.id ? vocalQcHtml(state.vocalQc) : '';
      const vocalBlock = take ? `<div class="source-section"><div class="source-section-head"><div><div class="eyebrow">QC VOCAL STEM</div><strong>Sibilance · cao độ · hơi thở</strong><small>${escape(vocalCapability.message)}</small></div><button class="button quiet small" data-source-vocal-qc="${escape(take.id)}" ${vocalCapability.ready ? '' : 'disabled'}>${icon('sparkle')} ${state.vocalQc?.target?.id === take.id ? 'QC lại vocal' : 'QC vocal stem'}</button></div>${state.vocalQcLoading ? '<p class="muted">Đang tách vocal và phân tích…</p>' : vocal || (vocalCapability.ready ? '<p class="muted small-text">Tách vocal bằng Demucs local, đo sibilance 5–9 kHz, jitter cao độ và hơi thở. Chỉ báo flag, không sửa file.</p>' : '')}</div>` : '';
      if (!take) panel.innerHTML = '<p class="muted">Chọn một take ở cột trái.</p>';
      else if (!summary) panel.innerHTML = `<div class="source-empty-tab"><strong>Chưa có báo cáo chất lượng</strong><p>Đo peak, loudness, crest, hiss, clipping, stereo và xuất spectrogram cho take này.</p><button class="button primary" data-source-analyze="${escape(take.id)}">${icon('sparkle')} Đo chất lượng</button></div>${sectionBlock}${vocalBlock}`;
      else {
        const key = `${summary.id}:${take.id}`;
        if (state.reportKey !== key || !state.report) { state.reportKey = key; state.report = null; if (state.reportLoading !== key) { state.reportLoading = key; loadReport(take, summary, key); } panel.innerHTML = `<p class="muted">Đang tải báo cáo…</p>${sectionBlock}${vocalBlock}`; return; }
        panel.innerHTML = `${reportHtml(state.report, take, summary)}${sectionBlock}${vocalBlock}`;
      }
    } else if (state.tab === 'reference') {
      const profile = state.referenceProfiles.find(item => item.id === state.referenceProfileId) || state.referenceProfiles[0] || null;
      if (profile && !state.referenceProfileId) state.referenceProfileId = profile.id;
      const target = take;
      panel.innerHTML = `<div class="source-reference"><div class="source-reference-head"><div><div class="eyebrow">SO VỚI REFERENCE</div><strong>${profile ? escape(profile.name) : 'Chưa có reference profile'}</strong><small>${profile ? `${profile.lufs?.toFixed(1) ?? '—'} LUFS · ${profile.sources?.length || 0} bài tham chiếu` : 'Dùng 1–3 bài pro để tạo curve tham chiếu; audio không được lưu.'}</small></div><button class="button quiet small" data-source-reference-manage>${icon('layers')} Hồ sơ tham chiếu</button></div>${profile ? `<div class="source-form-row"><label class="control-label">Profile<select id="source-reference-profile">${state.referenceProfiles.map(item => `<option value="${escape(item.id)}" ${item.id === profile.id ? 'selected' : ''}>${escape(item.name)}</option>`).join('')}</select></label><button class="button primary small" data-source-reference-compare="${escape(target?.id || '')}" ${target ? '' : 'disabled'}>${icon('sparkle')} So sánh với take này</button></div><p class="muted small-text">So sánh dùng DSP band 1/3 octave; không phải điểm chất lượng tuyệt đối. Delta dương = target sáng hơn reference.</p>` : '<p class="muted small-text">Tạo profile từ 1–3 bài pro. Server chỉ lưu curve/metric, xóa audio tạm sau khi phân tích.</p>'}${state.referenceLoading ? '<p class="muted">Đang phân tích take và so sánh…</p>' : state.referenceResult && target && state.referenceResult.target?.id === target.id ? referenceResultHtml(state.referenceResult) : ''}</div>`;
    } else {
      const versions = selectedVersions();
      const baseOptions = versions.map(version => `<option value="${escape(version.id)}">${escape(version.label)}</option>`).join('');
      panel.innerHTML = `<div class="source-process-form"><div class="eyebrow">THÊM BƯỚC XỬ LÝ</div>${take ? '<button class="button quiet" data-source-chain>Chuỗi hiệu ứng</button>' : ''}${!take ? '<p class="muted">Chọn một take ở cột trái.</p>' : `<label class="control-label">Bước<select id="source-step-type"><option value="denoise">Lọc nhiễu nền</option><option value="deharsh">Giảm gắt / tiếng rít</option><option value="loudnorm">Master loudnorm</option><option value="matchEq" ${state.referenceProfiles.length ? '' : 'disabled'}>Match EQ theo reference</option></select></label><div id="source-denoise-fields"><label class="control-label">Mức lọc nhiễu <output id="source-strength-label">40%</output><input id="source-strength" type="range" min="0" max="100" step="5" value="40"></label><p class="muted small-text">Mức > 70% có thể làm mỏng cymbal/nhạc cụ; nghe A/B trước khi duyệt.</p></div><div id="source-deharsh-fields" hidden><label class="control-label">Kiểu xử lý<select id="source-deharsh-mode"><option value="soften">Làm dịu chất âm gắt / nhựa</option><option value="whistle">Giảm rít kim loại ở một tần số</option></select></label><div id="source-whistle-field" hidden><label class="control-label">Tần số tiếng rít (Hz)<input id="source-whistle-frequency" type="number" min="1000" max="14000" step="1" value="6500"></label></div><label class="control-label">Mức giảm <output id="source-deharsh-strength-label">35%</output><input id="source-deharsh-strength" type="range" min="0" max="100" step="5" value="35"></label><p class="muted small-text">Làm dịu dùng EQ nhẹ ở 3,2 và 6,7 kHz. Với tiếng rít có cao độ ổn định, chọn tần số cần giảm và nghe A/B với take gốc.</p></div><div id="source-loudnorm-fields" hidden><label class="control-label">Loudness mục tiêu<select id="source-target"><option value="-14">-14 LUFS · YouTube/Spotify</option><option value="-16">-16 LUFS · Apple Music</option><option value="-23">-23 LUFS · Broadcast</option></select></label><label class="control-label">True peak<select id="source-true-peak"><option value="-1">-1.0 dBTP</option><option value="-1.5" selected>-1.5 dBTP</option><option value="-2">-2.0 dBTP</option></select></label></div><div id="source-matcheq-fields" hidden><label class="control-label">Reference profile<select id="source-match-profile">${state.referenceProfiles.map(profile => `<option value="${escape(profile.id)}">${escape(profile.name)} · ${profile.lufs?.toFixed(1) ?? '—'} LUFS</option>`).join('') || '<option value="">Chưa có profile</option>'}</select></label><label class="control-label">Mức áp dụng <output id="source-match-strength-label">60%</output><input id="source-match-strength" type="range" min="0" max="100" step="5" value="60"></label><p class="muted small-text">Match EQ chỉ kéo cân bằng tần số; nên thêm trước bước Master để loudnorm quyết định level cuối.</p></div><label class="control-label">Render từ<select id="source-base-version"><option value="">Take gốc</option>${baseOptions}</select></label><button class="button primary" data-source-apply="${escape(take.id)}">${icon('plus')} Áp dụng và tạo version</button><p class="muted small-text">Version luôn render lại từ take gốc theo toàn bộ danh sách bước. File gốc không bị ghi đè.</p>`}</div><div class="source-versions"><div class="eyebrow">VERSION ĐÃ TẠO</div>${versions.length ? versions.map((version, index) => `<article class="source-version-card ${version.id === source.approvedVersionId ? 'approved' : ''}"><div class="source-version-head"><div><strong>${escape(version.label)}</strong><small>${labelDate(version.createdAt)} · ${version.steps.map(stepLabel).map(escape).join(' + ')}</small></div>${version.id === source.approvedVersionId ? '<span class="chip source-master">MASTER</span>' : ''}${source.pendingVersionApprovals?.includes(version.id) ? '<span class="chip">Chờ duyệt từ MCP</span>' : ''}</div><div class="source-version-metrics"><span>${version.metrics?.lufs?.toFixed(1) ?? '—'} LUFS</span><span>TP ${version.metrics?.truePeakDb?.toFixed(1) ?? '—'} dB</span><span>Crest ${version.metrics?.crestDb?.toFixed(1) ?? '—'} dB</span></div><div class="source-version-actions"><button class="button quiet small" data-source-version-play="${escape(version.id)}">${icon('play')} Nghe</button>${versions[index + 1] ? `<button class="button quiet small" data-source-version-ab="${escape(version.id)}">${icon('play')} A/B bản trước</button>` : ''}<button class="button quiet small" data-source-original-ab="${escape(version.id)}">A/B take gốc</button><button class="button quiet small" data-source-delta="${escape(version.id)}">Nghe Delta</button>${version.id === source.approvedVersionId ? `<a class="button quiet small" href="/api/sources/${escape(source.id)}/versions/${escape(version.id)}/export/audio">Tải WAV đã duyệt</a><a class="button quiet small" download="approved-chain.json" href="/api/sources/${escape(source.id)}/versions/${escape(version.id)}/export/chain">Tải chuỗi đã duyệt</a>` : ''}<button class="button quiet small" data-source-version-analyze="${escape(version.id)}">${icon('sparkle')} Đo</button>${latestReport('version', version.id) ? `<button class="button quiet small" data-source-version-report="${escape(version.id)}">${icon('file')} Báo cáo</button>` : ''}<button class="button primary small" data-source-version-approve="${escape(version.id)}" ${version.id === source.approvedVersionId ? 'disabled' : ''}>${version.id === source.approvedVersionId ? 'Đang là master' : 'Duyệt master'}</button><button class="icon-button source-delete" data-source-version-delete="${escape(version.id)}" aria-label="Xóa version">${icon('trash')}</button></div></article>`).join('') : '<p class="muted small-text">Chưa có version. Thêm bước lọc nhiễu hoặc master ở trên.</p>'}</div>`;
    }
  }

  async function loadReport(take, summary, key) {
    try {
      const stored = await api(`/api/sources/${source.id}/reports/${summary.id}`);
      if (state.reportKey === key) { state.report = stored.report || stored; renderTab(main()); }
    } catch (error) { ctx.toast(error.message); state.reportLoading = ''; }
  }

  function reportHtml(report, take, summary) {
    const metrics = report.metrics || {}; const warnings = report.warnings || [];
    const fixed = (value, unit = '', digits = 1) => Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : '—';
    return `<div class="source-report"><div class="source-report-head"><div><div class="eyebrow">BÁO CÁO DSP · ${escape(take.name)}</div><strong>${warnings.some(item => item.level === 'danger') ? 'Có vấn đề' : warnings.some(item => item.level === 'warn') ? 'Cần chú ý' : 'Tốt'}</strong><small>${labelDate(summary.createdAt)}</small></div><button class="button quiet small" data-source-report-download="${escape(summary.id)}" data-source-report-take="${escape(take.id)}">Tải JSON</button></div><div class="report-grid"><div class="report-metric"><span>LUFS / LRA</span><strong>${fixed(metrics.lufs, ' LUFS')} / ${fixed(metrics.lra, ' LU')}</strong></div><div class="report-metric"><span>True peak</span><strong>${fixed(metrics.truePeakDb, ' dBTP')}</strong></div><div class="report-metric"><span>Crest</span><strong>${fixed(metrics.crestDb, ' dB')}</strong></div><div class="report-metric"><span>Clipping</span><strong>${fixed(metrics.clippingPercent, '%', 2)}</strong></div><div class="report-metric"><span>Noise floor / SNR</span><strong>${fixed(metrics.noiseFloorDb, ' dBFS')} / ${fixed(metrics.snrDb, ' dB')}</strong></div><div class="report-metric"><span>Stereo L/R</span><strong>${fixed(metrics.stereoCorrelation, '', 2)}</strong></div></div><div class="source-warning-list">${warnings.map(warning => `<div class="report-warning ${escape(warning.level)}"><strong>${escape(warning.title)}</strong><p>${escape(warning.detail)}</p><small>${escape(warning.action)}</small></div>`).join('')}</div>${report.spectrogram ? `<div class="report-spectrogram"><strong>Spectrogram</strong><img src="${report.spectrogram}" alt="Spectrogram ${escape(take.name)}"><a class="button quiet small" download="spectrogram.png" href="${report.spectrogram}">Tải spectrogram</a></div>` : ''}<p class="muted small-text">Số đo DSP tham khảo; cảnh báo hiss/transient có thể nhầm với nhạc cụ. Luôn nghe kiểm tra.</p></div>`;
  }

  function drawEmptyWave(root) {
    const canvas = root.querySelector('#source-waveform'); if (!canvas) return;
    const context = canvas.getContext('2d'); context.clearRect(0, 0, canvas.width, canvas.height);
    context.strokeStyle = '#426252'; context.lineWidth = 1; context.beginPath(); context.moveTo(0, canvas.height / 2); context.lineTo(canvas.width, canvas.height / 2); context.stroke();
  }

  async function drawWave(take) {
    const root = main(); const canvas = root?.querySelector('#source-waveform'); if (!canvas || !take) return;
    const key = take.url;
    if (state.peaks.has(key)) return drawPeaks(canvas, state.peaks.get(key));
    try {
      const response = await fetch(take.url); const blob = await response.blob(); const context = new AudioContext(); const decoded = await context.decodeAudioData(await blob.arrayBuffer()); await context.close();
      const channel = decoded.getChannelData(0); const count = 240; const peaks = Array.from({ length: count }, (_, index) => { const start = Math.floor(index * channel.length / count); const end = Math.floor((index + 1) * channel.length / count); let peak = 0; for (let offset = start; offset < end; offset += 8) peak = Math.max(peak, Math.abs(channel[offset])); return peak; });
      state.peaks.set(key, peaks); drawPeaks(canvas, peaks);
    } catch {}
  }

  function drawPeaks(canvas, peaks) {
    const context = canvas.getContext('2d'); const width = canvas.width; const height = canvas.height;
    context.clearRect(0, 0, width, height); context.fillStyle = '#b6ecd1'; context.globalAlpha = .65;
    const bar = width / peaks.length;
    peaks.forEach((peak, index) => { const value = Math.max(2, peak * height * .86); context.fillRect(index * bar, (height - value) / 2, Math.max(1, bar - 1), value); });
    context.globalAlpha = 1;
  }

  async function ensureGraph(root) {
    if (!state.graph) {
      const audio = root.querySelector('#source-audio'); const context = new AudioContext(); const source = context.createMediaElementSource(audio); const gain = context.createGain(); source.connect(gain); gain.connect(context.destination); state.graph = { context, audio, gain };
    }
    if (state.graph.context.state !== 'running') await state.graph.context.resume();
    return state.graph;
  }

  async function playItem(item, { normalize = false } = {}) {
    const root = main(); const audio = root?.querySelector('#source-audio'); if (!audio || !item) return;
    const lufs = lufsFor(item); if (normalize && !Number.isFinite(lufs)) { ctx.toast('Đo chất lượng trước khi cân âm lượng A/B. Bạn vẫn có thể bấm Nghe take để nghe bản gốc.'); return; }
    try {
      const graph = await ensureGraph(root);
      const previous = Number.isFinite(audio.currentTime) ? audio.currentTime : state.audioTime || 0;
      const changing = audio.dataset.itemId !== item.id;
      if (changing) { audio.src = item.url; audio.dataset.itemId = item.id; await new Promise(resolve => { if (audio.readyState >= 1) resolve(); else audio.addEventListener('loadedmetadata', resolve, { once: true }); }); audio.currentTime = previous; }
      const gainDb = normalize ? targetLufs - lufs : 0;
      graph.gain.gain.value = Math.pow(10, gainDb / 20);
      await graph.context.resume();
      await audio.play(); state.playing = true; state.currentItemId = item.id;
      root.querySelector('#source-player-toggle').innerHTML = icon('pause'); root.querySelector('#source-now-playing').textContent = item.name || item.label || 'Take'; root.querySelector('#source-player-gain').textContent = normalize ? `Chuẩn hóa ${targetLufs} LUFS · gain ${gainDb > 0 ? '+' : ''}${gainDb.toFixed(1)} dB` : 'Âm lượng gốc · chưa cân LUFS';
      drawWave(item);
    } catch (error) { ctx.toast(error.message || 'Không phát được take.'); }
  }

  function restorePlayer(root) {
    const item = [...source.takes, ...source.versions].find(entry => entry.id === state.currentItemId); if (!item) return;
    const audio = root.querySelector('#source-audio'); if (!audio) return;
    audio.src = item.url; audio.dataset.itemId = item.id;
    audio.addEventListener('loadedmetadata', () => { audio.currentTime = Math.min(state.audioTime || 0, Number(audio.duration) || 0); }, { once: true });
    root.querySelector('#source-now-playing').textContent = item.name || item.label || 'Take';
    drawWave(item);
  }

  async function rankTakes() {
    try {
      const job = await performJob('source-compare-takes', { sourceId: source.id, endpoint: `/api/sources/${source.id}/compare-takes`, title: 'Đang xếp hạng take' });
      if (!job?.result?.takes) return;
      const rows = job.result.takes.map(item => `<tr><td><strong>#${item.rank}</strong></td><td>${escape(item.name)}${item.rejected ? ' · đã loại' : ''}</td><td>${item.offsetSeconds > 0 ? '+' : ''}${item.offsetSeconds.toFixed(2)}s</td><td>${Number.isFinite(item.lufs) ? item.lufs.toFixed(1) : '—'}</td><td>${Number.isFinite(item.truePeakDb) ? item.truePeakDb.toFixed(1) : '—'}</td><td>${Number.isFinite(item.crestDb) ? item.crestDb.toFixed(1) : '—'}</td><td>${item.score.toFixed(1)}</td></tr>`).join('');
      ctx.modal(`<header><div><div class="eyebrow">SO SÁNH TAKE</div><h2>Xếp hạng theo envelope</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">Các take được căn envelope với take đầu; điểm chỉ là tổng hợp tham khảo từ loudness, true peak, crest, clipping và cảnh báo report. Đây không phải quyết định tự động — hãy nghe lại trước khi chọn.</p><div class="take-rank-wrap"><table class="take-rank-table"><thead><tr><th>Hạng</th><th>Take</th><th>Offset</th><th>LUFS</th><th>TP</th><th>Crest</th><th>Điểm</th></tr></thead><tbody>${rows}</tbody></table></div>`);
    } catch (error) { ctx.toast(error.message); }
  }

  async function analyzeVocalQc(take) {
    const capability = modelCapability(await api('/api/health').catch(() => null), 'separationModel');
    if (!capability.ready) { ctx.toast(capability.message); return; }
    if (!ctx.isSourceView('source', id)) return;
    state.vocalQcLoading = true; renderTab(main());
    try {
      const job = await performJob('source-vocal-qc', { sourceId: source.id, targetType: 'take', targetId: take.id, tonal: true, endpoint: `/api/sources/${source.id}/vocal-qc`, title: 'Đang QC vocal stem' });
      if (job?.result) state.vocalQc = job.result;
    } catch (error) { ctx.toast(error.message); }
    finally { state.vocalQcLoading = false; if (state.tab === 'check') renderTab(main()); }
  }

  async function analyzeSection(take) {
    state.sectionLoading = true; renderTab(main());
    try {
      const job = await performJob('source-section', { sourceId: source.id, targetType: 'take', targetId: take.id, endpoint: `/api/sources/${source.id}/sections`, title: 'Đang phân tích section' });
      if (job?.result) state.sectionResult = job.result;
    } catch (error) { ctx.toast(error.message); }
    finally { state.sectionLoading = false; if (state.tab === 'check') renderTab(main()); }
  }

  async function compareReference(takeId) {
    const take = source.takes.find(item => item.id === takeId); const profileId = state.referenceProfileId; if (!take || !profileId) return;
    state.referenceLoading = true; renderTab(main());
    try {
      const job = await performJob('reference-compare', { profileId, sourceId: source.id, targetType: 'take', targetId: take.id, endpoint: `/api/reference-profiles/${profileId}/compare`, title: 'Đang so sánh reference' });
      if (job?.result) { state.referenceResult = job.result; state.referenceProfileId = profileId; }
    } catch (error) { ctx.toast(error.message); }
    finally { state.referenceLoading = false; if (state.tab === 'reference') renderTab(main()); }
  }

  function versionsFor(takeId) { return source.versions.filter(version => version.takeId === takeId).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)); }

  async function showVersionReport(version) {
    const summary = latestReport('version', version.id); if (!summary) return;
    try {
      const stored = await api(`/api/sources/${source.id}/reports/${summary.id}`); const report = stored.report || stored;
      const dialog = ctx.modal(`<header><div><div class="eyebrow">BÁO CÁO VERSION</div><h2>${escape(version.label)}</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header>${reportHtml(report, { name: version.label }, summary)}`);
      const dl = dialog.querySelector('[data-source-report-download]'); if (dl) dl.onclick = () => downloadReport(summary.id);
    } catch (error) { ctx.toast(error.message); }
  }

  function bind(root) {
    root.addEventListener('click', async event => {
      const target = event.target.closest('button'); if (!target) return;
      if (target.matches('[data-source-restore]')) {
        target.disabled = true;
        try { await api(`/api/sources/${source.id}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: source.revision }) }); await reload(); ctx.toast('Đã khôi phục metadata từ bản dự phòng.'); }
        catch (error) { ctx.toast(error.message); target.disabled = false; }
        return;
      }
      if (target.matches('[data-source-back]')) { ctx.navigate('sources'); return; }
      if (target.matches('[data-source-add-takes]')) { root.querySelector('#source-take-file')?.click(); return; }
      if (target.matches('[data-source-edit]')) { editSourceDialog(ctx, source, async () => { await reload(); }); return; }
      if (target.matches('[data-source-approve]')) { approveDialog(ctx, source, async () => { await reload(); }); return; }
      const takeButton = target.closest('[data-source-take]');
      if (takeButton) { state.selectedTakeId = takeButton.dataset.sourceTake; state.report = null; state.versionAB = null; renderTakeList(root); renderTab(root); return; }
      if (target.matches('[data-source-tab]')) { state.tab = target.dataset.sourceTab; renderTab(root); return; }
      if (target.matches('#source-player-toggle')) {
        const audio = root.querySelector('#source-audio');
        if (!audio.src) { const take = selectedTake(); if (take) await playItem(take); return; }
        if (audio.paused) { await audio.play().catch(() => {}); target.innerHTML = icon('pause'); } else { audio.pause(); target.innerHTML = icon('play'); }
        return;
      }
      if (target.matches('[data-source-ab]')) { const id = target.dataset.sourceAb === 'a' ? state.abA : state.abB; const take = source.takes.find(item => item.id === id); if (take) await playItem(take, { normalize: true }); return; }
      if (target.matches('[data-take-rename]')) { await renameTake(target.dataset.takeRename); return; }
      if (target.matches('[data-take-play]')) { const take = source.takes.find(item => item.id === target.dataset.takePlay); if (take) { state.selectedTakeId = take.id; renderTakeList(root); await playItem(take); } return; }
      if (target.matches('[data-source-analyze]')) { await analyzeTake(source.takes.find(take => take.id === target.dataset.sourceAnalyze)); return; }
      if (target.matches('[data-source-apply]')) { await createVersion(root); return; }
      if (target.matches('[data-source-chain]')) {
        const take = selectedTake();
        const { effects } = await api('/api/effects');
        showEffectChain({
          ctx, take, versions: selectedVersions(), effects, profiles: state.referenceProfiles, escape,
          advisor: latestReport('take', take.id) ? async intent => {
            const reportId = latestReport('take', take.id).id;
            return api(`/api/sources/${source.id}/advisor`, { method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ takeId: take.id, reportId, revision: source.revision, intent }) });
          } : null,
          analyze: async region => {
            const job = await performJob('source-analyze', {
              targetType: 'take', targetId: take.id, region, endpoint: `/api/sources/${source.id}/analyze`
            });
            return job?.result?.report;
          },
          submit: async (steps, preview) => {
            const job = await performJob('source-version', {
              takeId: take.id, revision: source.revision, steps, preview, endpoint: `/api/sources/${source.id}/versions`
            });
            if (!preview && job?.result?.version) await reload();
            return job?.result;
          }
        });
        return;
      }
      if (target.matches('[data-source-version-play]')) { const version = source.versions.find(item => item.id === target.dataset.sourceVersionPlay); if (version) await playItem(version); return; }
      if (target.matches('[data-source-rank]')) { await rankTakes(); return; }
      if (target.matches('[data-source-vocal-qc]')) { const take = source.takes.find(item => item.id === target.dataset.sourceVocalQc); if (take) await analyzeVocalQc(take); return; }
      if (target.matches('[data-vocal-time]')) { const audio = root.querySelector('#source-audio'); if (!audio?.src) { const take = selectedTake(); if (take) await playItem(take); } const player = root.querySelector('#source-audio'); if (player) { player.currentTime = Number(target.dataset.vocalTime) || 0; await player.play().catch(() => {}); } return; }
      if (target.matches('[data-source-section]')) { const take = source.takes.find(item => item.id === target.dataset.sourceSection); if (take) await analyzeSection(take); return; }
      if (target.matches('[data-section-time]')) { const audio = root.querySelector('#source-audio'); if (!audio?.src) { const take = selectedTake(); if (take) await playItem(take); } const player = root.querySelector('#source-audio'); if (player) { player.currentTime = Number(target.dataset.sectionTime) || 0; await player.play().catch(() => {}); } return; }
      if (target.matches('[data-source-reference-manage]')) { referenceProfilesDialog(ctx, async () => { const payload = await api('/api/reference-profiles'); state.referenceProfiles = payload.profiles || []; if (state.referenceProfiles.length && !state.referenceProfiles.some(item => item.id === state.referenceProfileId)) state.referenceProfileId = state.referenceProfiles[0].id; renderTab(root); }); return; }
      if (target.matches('[data-source-reference-compare]')) { await compareReference(target.dataset.sourceReferenceCompare); return; }
      if (target.matches('[data-source-original-ab]')) {
        const version = source.versions.find(item => item.id === target.dataset.sourceOriginalAb);
        if (version) { state.versionAB = { current: version.id, previous: version.takeId }; state.tab = 'ab'; renderTab(root); }
        return;
      }
      if (target.matches('[data-source-version-ab]')) { const version = source.versions.find(item => item.id === target.dataset.sourceVersionAb); const list = versionsFor(version?.takeId); const index = list.findIndex(item => item.id === version?.id); if (version && list[index + 1]) { state.versionAB = { current: version.id, previous: list[index + 1].id }; state.tab = 'ab'; renderTab(root); } return; }
      if (target.matches('[data-source-version-ab-play]')) { if (!state.versionAB) return; const id = target.dataset.sourceVersionAbPlay === 'current' ? state.versionAB.current : state.versionAB.previous; const item = [...source.versions, ...source.takes].find(item => item.id === id); if (item) await playItem(item, { normalize: true }); return; }
      if (target.matches('[data-source-version-report]')) { const version = source.versions.find(item => item.id === target.dataset.sourceVersionReport); if (version) await showVersionReport(version); return; }
      if (target.matches('[data-source-delta]')) {
        const job = await performJob('source-difference', {
          endpoint: `/api/sources/${source.id}/difference`, revision: source.revision, versionId: target.dataset.sourceDelta
        });
        if (job?.state === 'done') {
          const { audioUrl, report } = job.result;
          ctx.modal(`<header><h2>Tín hiệu sai biệt</h2><button class="icon-button" data-close aria-label="Đóng">×</button></header>
            <p>Gốc trừ version. Có thể chứa nhạc cụ, giọng hát và sai biệt pha.</p>
            <p>RMS ${report.rmsDbfs.toFixed(1)} dBFS · Peak ${report.peakDbfs.toFixed(1)} dBFS</p>
            <audio controls preload="metadata" src="${escape(audioUrl)}"></audio>`);
        }
        return;
      }
      if (target.matches('[data-source-version-analyze]')) { const version = source.versions.find(item => item.id === target.dataset.sourceVersionAnalyze); if (version) await analyzeVersion(version); return; }
      if (target.matches('[data-source-version-approve]')) { await approveVersion(target.dataset.sourceVersionApprove); return; }
      if (target.matches('[data-source-version-delete]')) { await deleteVersion(target.dataset.sourceVersionDelete); return; }
      if (target.matches('[data-source-report-download]')) { await downloadReport(target.dataset.sourceReportDownload); return; }
      if (target.matches('[data-take-analyze]')) { const take = source.takes.find(item => item.id === target.dataset.takeAnalyze); if (take) await analyzeTake(take); return; }
      if (target.matches('[data-take-delete]')) { await deleteTake(target.dataset.takeDelete); return; }
      if (target.matches('[data-take-reject]')) { await toggleReject(target.dataset.takeReject); return; }
    });
    root.addEventListener('change', event => {
      const element = event.target;
      if (element.id === 'source-reference-profile') { state.referenceProfileId = element.value; state.referenceResult = null; renderTab(root); }
      if (element.id === 'source-ab-a' || element.id === 'source-ab-b') { if (element.id === 'source-ab-a') state.abA = element.value; else state.abB = element.value; renderTab(root); }
      if (element.id === 'source-deharsh-mode') root.querySelector('#source-whistle-field').hidden = element.value !== 'whistle';
      if (element.id === 'source-step-type') { root.querySelector('#source-deharsh-fields').hidden = element.value !== 'deharsh'; const loud = root.querySelector('#source-loudnorm-fields'); const denoise = root.querySelector('#source-denoise-fields'); const match = root.querySelector('#source-matcheq-fields'); if (loud) loud.hidden = element.value !== 'loudnorm'; if (denoise) denoise.hidden = element.value !== 'denoise'; if (match) match.hidden = element.value !== 'matchEq'; }
    });
    root.addEventListener('input', event => { if (event.target.id === 'source-deharsh-strength') root.querySelector('#source-deharsh-strength-label').textContent = event.target.value + '%'; if (event.target.id === 'source-strength') { const label = root.querySelector('#source-strength-label'); if (label) label.textContent = `${event.target.value}%`; } if (event.target.id === 'source-match-strength') { const label = root.querySelector('#source-match-strength-label'); if (label) label.textContent = `${event.target.value}%`; } });
    root.addEventListener('timeupdate', event => { if (event.target.id !== 'source-audio') return; const audio = event.target; const seek = root.querySelector('#source-seek'); const clock = root.querySelector('#source-clock'); if (seek) seek.value = String(audio.currentTime || 0); if (clock) clock.textContent = `${time(audio.currentTime || 0)} / ${time(Number.isFinite(audio.duration) ? audio.duration : 0)}`; state.audioTime = audio.currentTime || 0; });
    const fileInput = root.querySelector('#source-take-file');
    if (fileInput) fileInput.onchange = async event => { const files = [...event.target.files]; event.target.value = ''; await importTakes(files); };
    const seek = root.querySelector('#source-seek'); if (seek) seek.oninput = () => { const audio = root.querySelector('#source-audio'); if (audio) audio.currentTime = Number(seek.value); };
    const audio = root.querySelector('#source-audio');
    if (audio) {
      audio.onended = () => { state.playing = false; const button = root.querySelector('#source-player-toggle'); if (button) button.innerHTML = icon('play'); };
      audio.onplay = () => { const button = root.querySelector('#source-player-toggle'); if (button) button.innerHTML = icon('pause'); };
      audio.onpause = () => { const button = root.querySelector('#source-player-toggle'); if (button) button.innerHTML = icon('play'); };
      audio.onloadedmetadata = () => { const seek = root.querySelector('#source-seek'); const clock = root.querySelector('#source-clock'); if (seek) seek.max = String(audio.duration || 0); if (clock) clock.textContent = `${time(audio.currentTime || 0)} / ${time(audio.duration || 0)}`; };
      audio.ontimeupdate = () => { const seek = root.querySelector('#source-seek'); const clock = root.querySelector('#source-clock'); if (seek) seek.value = String(audio.currentTime || 0); if (clock) clock.textContent = `${time(audio.currentTime || 0)} / ${time(Number.isFinite(audio.duration) ? audio.duration : 0)}`; state.audioTime = audio.currentTime || 0; };
    }
    const take = selectedTake(); if (take) drawWave(take);
  }

  async function reload() {
    try { source = await api(`/api/sources/${source.id}`); state.report = null; state.reportKey = ''; state.reportLoading = ''; render(); }
    catch (error) { ctx.toast(error.message); }
  }

  async function analyzeTake(take) {
    if (!take) return;
    try {
      const job = await performJob('source-analyze', { sourceId: source.id, targetType: 'take', targetId: take.id, endpoint: `/api/sources/${source.id}/analyze`, title: 'Đang đo chất lượng take' });
      if (!job) return; state.selectedTakeId = take.id; state.tab = 'check'; await reload(); ctx.toast('Đã đo xong take.');
    } catch (error) { ctx.toast(error.message); }
  }

  async function analyzeVersion(version) {
    try { const job = await performJob('source-analyze', { sourceId: source.id, targetType: 'version', targetId: version.id, endpoint: `/api/sources/${source.id}/analyze`, title: 'Đang đo chất lượng version' }); if (job) { await reload(); ctx.toast('Đã đo xong version.'); } } catch (error) { ctx.toast(error.message); }
  }

  async function importTakes(files) {
    const available = 8 - source.takes.length; if (available <= 0) { ctx.toast('Bộ take đã đủ 8 file.'); return; }
    const selected = files.slice(0, available); if (files.length > available) ctx.toast(`Chỉ thêm ${available} file để giữ giới hạn 8 take.`);
    let added = 0; const status = main()?.querySelector('#source-save-state');
    for (const file of selected) {
      if (status) status.textContent = `Đang tải ${added + 1}/${selected.length}…`;
      try { const duration = await audioDuration(file); await uploadTake(source.id, file, duration); added += 1; }
      catch (error) { ctx.toast(`${file.name}: ${error.message}`); }
    }
    await reload(); if (added) ctx.toast(`Đã thêm ${added} take.`);
  }

  async function renameTake(id) {
    const take = source.takes.find(item => item.id === id); if (!take) return;
    const dialog = ctx.modal(`<header><div><div class="eyebrow">ĐỔI TÊN TAKE</div><h2>${escape(take.name)}</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><label class="control-label">Tên mới<input id="rename-take-name" maxlength="200" value="${escape(take.name)}"></label><footer><button class="button quiet" data-close>Hủy</button><button class="button primary" id="confirm-take-rename">Lưu tên</button></footer>`);
    dialog.querySelector('#confirm-take-rename').onclick = async event => {
      const name = dialog.querySelector('#rename-take-name').value.trim(); if (!name) { ctx.toast('Tên take không được để trống.'); return; }
      event.currentTarget.disabled = true;
      try { await api(`/api/sources/${source.id}/takes/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, expectedRevision: source.revision }) }); dialog.close(); await reload(); }
      catch (error) { ctx.toast(error.message); event.currentTarget.disabled = false; }
    };
  }

  async function deleteTake(id) {
    const take = source.takes.find(item => item.id === id); if (!take) return;
    const dialog = ctx.modal(`<header><div><div class="eyebrow">XÓA TAKE</div><h2>Xóa “${escape(take.name)}”?</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">Các version và report của take này cũng sẽ bị xóa. File gốc không thể khôi phục nếu không có bản sao.</p><footer><button class="button quiet" data-close>Giữ lại</button><button class="button danger" id="confirm-take-delete">Xóa take</button></footer>`);
    dialog.querySelector('#confirm-take-delete').onclick = async event => { event.currentTarget.disabled = true; try { await api(`/api/sources/${source.id}/takes/${id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: source.revision }) }); dialog.close(); await reload(); } catch (error) { ctx.toast(error.message); event.currentTarget.disabled = false; } };
  }

  async function toggleReject(id) {
    const take = source.takes.find(item => item.id === id); if (!take) return;
    try { await api(`/api/sources/${source.id}/takes/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rejected: !take.rejected, expectedRevision: source.revision }) }); await reload(); }
    catch (error) { ctx.toast(error.message); }
  }

  async function createVersion(root) {
    const take = selectedTake(); if (!take) return;
    const type = root.querySelector('#source-step-type')?.value;
    let step;
    if (type === 'deharsh') {
      const mode = root.querySelector('#source-deharsh-mode').value;
      const frequency = root.querySelector('#source-whistle-frequency');
      if (mode === 'whistle' && (!frequency.value || !frequency.reportValidity())) {
        ctx.toast('Nhập tần số tiếng rít từ 1.000 đến 14.000 Hz.');
        return;
      }
      step = { type, mode, strength: root.querySelector('#source-deharsh-strength').valueAsNumber / 100 };
      if (mode === 'whistle') step.frequency = frequency.valueAsNumber;
    } else step = type === 'denoise' ? { type, strength: Number(root.querySelector('#source-strength')?.value || 40) / 100 } : type === 'matchEq' ? { type: 'matchEq', profileId: root.querySelector('#source-match-profile')?.value, strength: Number(root.querySelector('#source-match-strength')?.value || 60) / 100 } : { type: 'loudnorm', targetLufs: Number(root.querySelector('#source-target')?.value || -14), truePeak: Number(root.querySelector('#source-true-peak')?.value || -1.5) };
    const baseVersionId = root.querySelector('#source-base-version')?.value || null;
    try {
      const job = await performJob('source-version', { sourceId: source.id, takeId: take.id, baseVersionId, step, endpoint: `/api/sources/${source.id}/versions`, title: 'Đang render version' });
      if (!job) return; state.tab = 'process'; await reload(); ctx.toast('Đã tạo version mới.'); drawWave(take);
    } catch (error) { ctx.toast(error.message); }
  }

  async function approveVersion(id) {
    try { await api(`/api/sources/${source.id}/versions/${id}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approved: true, expectedRevision: source.revision }) }); await reload(); ctx.toast('Đã duyệt master.'); }
    catch (error) { ctx.toast(error.message); }
  }

  async function deleteVersion(id) {
    const version = source.versions.find(item => item.id === id); if (!version) return;
    const dialog = ctx.modal(`<header><div><div class="eyebrow">XÓA VERSION</div><h2>Xóa version này?</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">Take gốc vẫn còn. Version này không thể khôi phục.</p><footer><button class="button quiet" data-close>Giữ lại</button><button class="button danger" id="confirm-version-delete">Xóa version</button></footer>`);
    dialog.querySelector('#confirm-version-delete').onclick = async event => { event.currentTarget.disabled = true; try { await api(`/api/sources/${source.id}/versions/${id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: source.revision }) }); dialog.close(); await reload(); } catch (error) { ctx.toast(error.message); event.currentTarget.disabled = false; } };
  }

  async function downloadReport(id) {
    try { const stored = await api(`/api/sources/${source.id}/reports/${id}`); const blob = new Blob([JSON.stringify(stored, null, 2)], { type: 'application/json' }); const link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = `source-report-${id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000); }
    catch (error) { ctx.toast(error.message); }
  }

  render();
  if (state.selectedTakeId) drawWave(selectedTake());
  api('/api/reference-profiles').then(payload => { state.referenceProfiles = payload.profiles || []; if (state.referenceProfiles.length && !state.referenceProfileId) state.referenceProfileId = state.referenceProfiles[0].id; if (state.tab === 'reference' || state.tab === 'process') { renderTab(main()); } }).catch(() => {});
}

function editSourceDialog(ctx, source, done) {
  const dialog = ctx.modal(`<header><div><div class="eyebrow">THÔNG TIN BỘ TAKE</div><h2>Sửa thông tin</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><div class="source-form"><label class="control-label">Tên bài<input id="edit-source-title" maxlength="120" value="${escape(source.title)}"></label><label class="control-label">Nghệ sĩ<input id="edit-source-artist" maxlength="2000" value="${escape(source.artist)}"></label><label class="control-label">Style prompt<textarea id="edit-source-prompt" rows="3" maxlength="2000">${escape(source.prompt)}</textarea></label><label class="control-label">Ghi chú<textarea id="edit-source-notes" rows="2" maxlength="2000">${escape(source.notes)}</textarea></label></div><footer><button class="button quiet" data-close>Hủy</button><button class="button primary" id="save-source-info">Lưu</button></footer>`);
  dialog.querySelector('#save-source-info').onclick = async event => { const button = event.currentTarget; button.disabled = true; try { await api(`/api/sources/${source.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ patch: { title: dialog.querySelector('#edit-source-title').value, artist: dialog.querySelector('#edit-source-artist').value, prompt: dialog.querySelector('#edit-source-prompt').value, notes: dialog.querySelector('#edit-source-notes').value }, expectedRevision: source.revision }) }); dialog.close(); await done(); } catch (error) { ctx.toast(error.message); button.disabled = false; } };
}

function approveDialog(ctx, source, done) {
  if (!source.versions.length) { ctx.toast('Chưa có version để duyệt.'); return; }
  const dialog = ctx.modal(`<header><div><div class="eyebrow">DUYỆT MASTER</div><h2>Chọn version làm master</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><label class="control-label">Version<select id="approve-version">${source.versions.map(version => `<option value="${escape(version.id)}" ${version.id === source.approvedVersionId ? 'selected' : ''}>${escape(version.label)} · ${version.metrics?.lufs?.toFixed(1) ?? '—'} LUFS</option>`).join('')}</select></label><p class="muted small-text">Chỉ một version được duyệt tại một thời điểm. Duyệt version mới sẽ bỏ duyệt version cũ.</p><footer><button class="button quiet" data-close>Hủy</button><button class="button primary" id="confirm-approve">Duyệt master</button></footer>`);
  dialog.querySelector('#confirm-approve').onclick = async event => { event.currentTarget.disabled = true; try { await api(`/api/sources/${source.id}/versions/${dialog.querySelector('#approve-version').value}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approved: true, expectedRevision: source.revision }) }); dialog.close(); await done(); } catch (error) { ctx.toast(error.message); event.currentTarget.disabled = false; } };
}

export async function referenceProfilesDialog(ctx, onChange = () => {}) {
  let payload;
  try { payload = await api('/api/reference-profiles'); }
  catch (error) { ctx.toast(error.message); return; }
  const dialog = ctx.modal(`<header><div><div class="eyebrow">REFERENCE PROFILES</div><h2>Hồ sơ tham chiếu</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><div class="reference-profiles-list">${payload.profiles?.length ? payload.profiles.map(profile => `<div class="reference-profile-row"><div><strong>${escape(profile.name)}</strong><small>${profile.lufs?.toFixed(1) ?? '—'} LUFS · ${profile.crestDb?.toFixed(1) ?? '—'} dB crest · ${profile.sources?.length || 0} bài</small></div><button class="icon-button source-delete" data-reference-delete="${escape(profile.id)}" aria-label="Xóa profile">${icon('trash')}</button></div>`).join('') : '<p class="muted small-text">Chưa có profile. Tạo từ 1–3 bài pro để có curve tham chiếu.</p>'}</div><div class="source-process-form"><div class="eyebrow">TẠO PROFILE MỚI</div><label class="control-label">Tên profile<input id="reference-name" maxlength="120" placeholder="Ví dụ: synthpop 2024"></label><label class="control-label">Audio tham chiếu (1–3 file)<input id="reference-files" type="file" accept="audio/*" multiple></label><button class="button primary" id="create-reference-profile">${icon('sparkle')} Phân tích và lưu profile</button><p class="muted small-text">Audio chỉ dùng để phân tích local; server xóa file tạm sau khi lưu profile. Không lưu bản quyền audio.</p></div>`);
  dialog.querySelectorAll('[data-reference-delete]').forEach(button => button.onclick = async () => {
    button.disabled = true;
    try { await api(`/api/reference-profiles/${button.dataset.referenceDelete}`, { method: 'DELETE' }); button.closest('.reference-profile-row')?.remove(); ctx.toast('Đã xóa reference profile.'); await onChange(); }
    catch (error) { ctx.toast(error.message); button.disabled = false; }
  });
  dialog.querySelector('#create-reference-profile').onclick = async event => {
    const name = dialog.querySelector('#reference-name').value.trim(); const files = [...dialog.querySelector('#reference-files').files];
    if (!name) { ctx.toast('Hãy nhập tên profile.'); return; }
    if (!files.length || files.length > 3) { ctx.toast('Chọn 1–3 file audio tham chiếu.'); return; }
    const button = event.currentTarget; button.disabled = true; button.textContent = 'Đang tải file…';
    const mediaIds = [];
    try {
      for (const file of files) { const asset = await uploadMedia(file, { temporary: true }); mediaIds.push(asset.id); }
      const job = await performJob('reference-analyze', { name, mediaIds, endpoint: '/api/reference-profiles', title: 'Đang tạo reference profile' });
      if (!job?.result?.profile) { ctx.toast('Chưa tạo được reference profile.'); return; }
      dialog.close(); ctx.toast('Đã tạo reference profile.'); await onChange(job.result.profile);
    } catch (error) { ctx.toast(error.message); }
    finally { button.disabled = false; button.textContent = 'Phân tích và lưu profile'; }
  };
}

export async function sourcePickerDialog(ctx) {
  try {
    const list = await api('/api/sources'); const approved = (list.sources || []).filter(source => source.approvedVersionId);
    if (!approved.length) { ctx.toast('Chưa có bộ take nào được duyệt master.'); return; }
    const details = await Promise.all(approved.map(async source => { try { return await api(`/api/sources/${source.id}`); } catch { return null; } }));
    const choices = details.filter(Boolean).map(source => { const version = source.versions.find(item => item.id === source.approvedVersionId); return version ? { source, version } : null; }).filter(Boolean);
    if (!choices.length) { ctx.toast('Không tìm thấy master đã duyệt.'); return; }
    const dialog = ctx.modal(`<header><div><div class="eyebrow">NGUỒN NHẠC</div><h2>Chọn master cho dự án</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><div class="source-master-list">${choices.map(({ source, version }) => `<button class="source-master-choice" data-source-master="${escape(source.id)}" data-source-version="${escape(version.id)}"><span class="quick-icon mint">${icon('music')}</span><span><strong>${escape(source.title)}</strong><small>${escape(version.label)} · ${version.metrics?.lufs?.toFixed(1) ?? '—'} LUFS</small></span>${icon('arrow')}</button>`).join('')}</div><p class="muted small-text">Master sẽ được sao chép vào kho media của dự án; file nguồn vẫn giữ nguyên.</p>`);
    dialog.querySelectorAll('[data-source-master]').forEach(button => button.onclick = async () => {
      button.disabled = true;
      try { const asset = await api(`/api/sources/${button.dataset.sourceMaster}/adopt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ versionId: button.dataset.sourceVersion }) }); if (asset.reconciliationRequired) throw new Error('Bản sao đã được tạo. Kiểm tra nhật ký trước khi đưa vào dự án.'); dialog.close(); ctx.attachToProject(asset); ctx.toast('Đã đưa master vào dự án.'); }
      catch (error) { ctx.toast(error.message); button.disabled = false; }
    });
  } catch (error) { ctx.toast(error.message); }
}
