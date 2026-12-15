import { modelCapability } from './model-capability.js';
import { renderAlbums } from './albums.js';
import { createProject, demoProject, loadProjects, saveProjects, saveDraft, cacheRecoveryNotice, validateProject, makeId, fonts, normalizeVisualizer, lyricAnimations, overlayAnimations, backgroundAnimations, normalizeOverlay, normalizeBackgroundSlides, backgroundSlideTimeline } from './store.js';
import { AudioEngine, getDemoAudio, drawVisualizer } from './audio-engine.js';
import { mixTrackGains, normalizeTrackVolume } from './audio-mix.js';
import { updateLyric, applyLyricLayout, syncOverlay, syncBackgroundFrame } from './scene.js';
import { api, uploadMedia, performJob } from './workflow.js';
import { EditHistory, adjustWord, wordContext, splitSentence, mergeSentence, refreshReviewCount } from './editing.js';
import { TimelineEditor } from './timeline.js';
import { ProjectLibrary } from './library.js';
import { icon, escape, time, storageSize } from './ui-format.js';
import { renderSourcesPage, openSourceSet, sourcePickerDialog } from './sources.js';

const storageRow = (label, value) => `<div class="storage-row"><span>${label}</span><strong>${value}</strong></div>`;
const lyricAnimationLabels = { none: 'Tĩnh · không chạy', fade: 'Mờ dần', slideUp: 'Trượt lên', slideDown: 'Trượt xuống', zoom: 'Phóng nhẹ', blur: 'Mờ ảo', typewriter: 'Đánh máy', wave: 'Lượn sóng', pulse: 'Nhịp nhẹ', glow: 'Phát sáng theo nhịp', karaokePop: 'Karaoke · từ nhô lên', wordRise: 'Karaoke · từ trượt lên' };
const overlayAnimationLabels = { none: 'Tĩnh · không chạy', fade: 'Mờ dần', slideUp: 'Trượt lên', slideDown: 'Trượt xuống', zoom: 'Phóng nhẹ', blur: 'Mờ ảo', typewriter: 'Đánh máy', pulse: 'Nhịp nhẹ', glow: 'Phát sáng theo nhịp', float: 'Trôi nhẹ' };
const lyricTemplates = [
  { key: 'aurora', name: 'Aurora', description: 'Cực quang · xanh ngọc' },
  { key: 'ember', name: 'Ember', description: 'Ấm áp · hoàng hôn' },
  { key: 'midnight', name: 'Midnight', description: 'Tĩnh lặng · xanh đêm' },
  { key: 'neon', name: 'Neon', description: 'Synthwave · lưới neon' },
  { key: 'ocean', name: 'Ocean', description: 'Đại dương · xanh sâu' },
  { key: 'vinyl', name: 'Vinyl', description: 'Đĩa than · analog' },
  { key: 'minimal', name: 'Minimal', description: 'Tối giản · đường nét' },
  { key: 'city', name: 'City', description: 'Thành phố · đêm khuya' },
  { key: 'blossom', name: 'Blossom', description: 'Hoa · hồng phấn' },
  { key: 'noir', name: 'Noir', description: 'Đen trắng · điện ảnh' },
  { key: 'paper', name: 'Paper', description: 'Giấy cũ · sepia' },
  { key: 'forest', name: 'Forest', description: 'Rừng · xanh thẫm' },
  { key: 'sunrise', name: 'Sunrise', description: 'Bình minh · san hô' }
];
const backgroundAnimationLabels = { none: 'Tĩnh · không chạy', kenburnsIn: 'Ken Burns · zoom vào', kenburnsOut: 'Ken Burns · zoom ra', panLeft: 'Trượt sang trái', panRight: 'Trượt sang phải', panUp: 'Trượt lên', float: 'Trôi nhẹ', drift: 'Drift chậm' };
let projects = loadProjects();
let page = 'home';
let currentSourceId = '';
let project;
let selectedLine = null;
let playing = false;
let currentTime = 0;
let lastFrame = 0;
let audioUrl = '';
let backgroundUrl = '';
let backgroundAudioUrl = '';
let volume = 1;
let toastTimeout;
let persistTimeout;
const audio = new Audio();
const backgroundAudio = new Audio();
backgroundAudio.onerror = () => { if (backgroundAudioUrl && page === 'editor') toast('Không đọc được âm thanh video nền. Hãy lấy lại âm thanh từ video.'); };
audio.volume = 1; backgroundAudio.volume = 1;
const engine = new AudioEngine(audio, backgroundAudio);
let sourceIsDemo = false;
let inspectorTab = 'text';
let stageObserver;
let currentAudioFile;
let currentBackgroundFile;
let activeUploads = {};
let videoAudioTask = null;
const mediaRevisions = new WeakMap();
const editHistory = new EditHistory();
let historyProjectId = '';
let timelineEditor;
let auditionEnd = null;
let timelineView = { zoom: 0, scrollLeft: 0, wordId: null, loop: { enabled: false, start: 0, end: 0 } };
const app = document.querySelector('#app');
let storageNotice = '';
let backupOpening = false;
const diskLibrary = new ProjectLibrary({ status: updateDiskStatus, conflict: preserveConflictingProject });

function toast(message) {
  const element = document.querySelector('#toast');
  element.textContent = message;
  element.classList.add('visible');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => element.classList.remove('visible'), 3500);
}

function persist() {
  if (historyProjectId === project.id && !timelineEditor?.drag) { editHistory.commit(project); updateHistoryButtons(); }
  project.updatedAt = Date.now();
  const index = projects.findIndex(item => item.id === project.id);
  if (index < 0) projects.unshift(project); else projects[index] = project;
  try { saveProjects(projects); }
  catch { toast('Bộ nhớ trình duyệt đã đầy. Hãy tải file dự án để giữ thay đổi.'); }
  diskLibrary.enqueue(project);
}

function scheduleSave(group) {
  if (!timelineEditor?.drag) { try { saveDraft(project, diskLibrary.state(project.id)); } catch { updateDiskStatus(project.id, 'Bản nháp trình duyệt đầy · đang thử lưu ổ đĩa', 'offline'); } }
  if (historyProjectId === project.id && !timelineEditor?.drag) {
    const focus = document.activeElement;
    const focusKey = focus?.dataset.lineText ? `line:${focus.dataset.lineText}` : focus?.dataset.style ? `style:${focus.dataset.style}` : focus?.dataset.wave ? `wave:${focus.dataset.wave}` : focus?.id;
    editHistory.commit(project, group ?? (focusKey && ['INPUT', 'TEXTAREA', 'SELECT'].includes(focus.tagName) ? `field:${focusKey}` : null));
    updateHistoryButtons();
  }
  document.querySelector('#save-state')?.replaceChildren(document.createTextNode('Đang lưu…'));
  const indicator = document.querySelector('#save-state'); if (indicator) indicator.dataset.state = 'pending';
  clearTimeout(persistTimeout);
  persistTimeout = setTimeout(persist, 400);
}

function sidebar() {
  const activePage = page === 'source' ? 'sources' : page;
  return `<aside class="sidebar"><a class="brand" href="#" data-action="home"><span class="brand-mark">${icon('wave')}</span><span class="brand-name">Minh Âm Studio</span></a><nav><div class="nav-group"><span class="nav-group-label">LÀM VIỆC</span>${[['home', 'grid', 'Dự án'], ['sources', 'music', 'Nguồn nhạc'], ['albums', 'layers', 'Album Studio']].map(([target, glyph, label]) => `<button data-page="${target}" class="nav-item ${activePage === target ? 'active' : ''}">${icon(glyph)}${label}${target === 'home' ? `<span class="nav-count">${projects.length}</span>` : ''}</button>`).join('')}</div><div class="nav-group"><span class="nav-group-label">SÁNG TẠO</span>${[['templates', 'layers', 'Kho giao diện'], ['tools', 'wave', 'Công cụ']].map(([target, glyph, label]) => `<button data-page="${target}" class="nav-item ${activePage === target ? 'active' : ''}">${icon(glyph)}${label}</button>`).join('')}</div></nav><div class="sidebar-bottom"><div class="local-status"><span></span> Không gian làm việc local</div><p>Dữ liệu dự án được lưu trong<br>trình duyệt trên máy này.</p><div class="profile"><div class="avatar">M</div><div><strong>Minh Âm Studio</strong><small>Local · v0.3</small></div><span class="beta">DEV</span></div></div></aside>`;
}

function sourceContext() {
  return {
    app, sidebar: sidebar(), toast, modal,
    isSourceView: (target, id) => page === target && (target !== 'source' || currentSourceId === id),
    navigate: (target, id = '') => {
      if (target === 'sources') { page = 'sources'; currentSourceId = ''; renderSourcesPage(sourceContext()); }
      else if (target === 'source' && id) { page = 'source'; currentSourceId = id; openSourceSet(id, sourceContext()); }
      else if (target === 'home') { page = 'home'; home(); }
    },
    attachToProject: asset => attachAudioAsset(asset)
  };
}

function homeContent() {
  app.innerHTML = `${sidebar()}<main class="dashboard"><header class="page-header"><div class="breadcrumb">Workspace <span>/</span> Dự án</div><button class="button quiet" data-action="import">${icon('folder')} Mở file dự án</button></header><section class="welcome"><div><div class="eyebrow"><span></span> MADE FOR YOUR MUSIC</div><h1>Để âm nhạc<br><em>kể câu chuyện của bạn.</em></h1><p>Từ giai điệu đầu tiên đến khung hình cuối cùng.<br>Tạo lyric video và karaoke theo cách của riêng bạn.</p><div class="hero-actions"><button class="button primary" data-action="new">${icon('plus')} Tạo dự án mới</button><button class="button ghost" data-action="demo">${icon('play')} Khám phá bản mẫu</button></div><div class="hero-note">${icon('check')} Không cần tài khoản <span>·</span> Giao diện thử nghiệm</div></div><div class="hero-art"><div class="orbit orbit-one"></div><div class="orbit orbit-two"></div><div class="record"><div class="record-label">L<span>YOUR SOUND<br>YOUR STORY</span></div></div><div class="floating-tag tag-one">${icon('music')} Một giai điệu. Vạn cảm xúc.</div><div class="floating-tag tag-two">${icon('wave')} <span>${Array.from({ length: 18 }, (_, index) => `<i style="height:${10 + Math.sin(index * 2) ** 2 * 22}px"></i>`).join('')}</span></div><span class="art-caption">CREATE SOMETHING THAT FEELS.</span></div></section><section class="quick-grid"><button class="quick-card" data-action="new" data-mode="lyric"><span class="quick-icon mint">Aa</span><div><strong>Video Lyric</strong><p>Biến lời ca thành hình ảnh</p></div><span class="card-arrow">↗</span></button><button class="quick-card" data-action="new" data-mode="karaoke"><span class="quick-icon peach">${icon('music')}</span><div><strong>Karaoke</strong><p>Từng câu hát, đúng nhịp cảm xúc</p></div><span class="card-arrow">↗</span></button><button class="quick-card" data-page="sources"><span class="quick-icon lavender">${icon('wave')}</span><div><strong>Nguồn nhạc</strong><p>Gom take, đo và duyệt master</p></div><span class="card-arrow">↗</span></button><button class="quick-card" data-action="shorts"><span class="quick-icon mint">${icon('play')}</span><div><strong>Cắt short</strong><p>Cắt 1–2 đoạn từ video đã xuất</p></div><span class="card-arrow">↗</span></button></section><section class="projects-section"><div class="section-heading"><div><h2>Dự án gần đây <span>${projects.length}</span></h2><p>Tiếp tục câu chuyện còn đang viết dở.</p></div><label class="search-box">⌕ <input id="search" placeholder="Tìm dự án…" aria-label="Tìm dự án"></label></div><div class="project-grid" id="project-grid">${projectCards()}</div></section><footer class="dashboard-footer"><span>MINH ÂM STUDIO / CREATIVE WORKSPACE</span><span>Âm nhạc của bạn. Không gian của bạn.</span></footer></main>`;
}

function home() { homeContent(); mountLibraryChrome(); }

function confirmProjectDelete(id) {
  const owner = projects.find(item => item.id === id); if (!owner) return;
  const dialog = modal(`<header><div><div class="eyebrow">XÓA DỰ ÁN</div><h2>Xóa “${escape(owner.title)}”?</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">Dự án và các bản lưu dự phòng sẽ bị xóa khỏi danh sách và ổ đĩa. File nhạc, ảnh dùng chung trong kho local sẽ được giữ lại.</p><p class="delete-project-error" role="status"></p><footer><button type="button" class="button quiet" data-close>Giữ lại</button><button type="button" class="button danger" id="confirm-delete-project">Xóa dự án</button></footer>`);
  const button = dialog.querySelector('#confirm-delete-project');
  button.onclick = async () => {
    button.disabled = true; button.textContent = 'Đang xóa…';
    try {
      await diskLibrary.deleteProject(owner);
      projects = projects.filter(item => item.id !== id); saveProjects(projects); dialog.close(); home(); toast('Đã xóa dự án và các bản dự phòng.');
    } catch (error) {
      if (error.current) await diskLibrary.acknowledge(error.current).catch(() => {});
      dialog.querySelector('.delete-project-error').textContent = error.message;
      button.disabled = false; button.textContent = 'Thử xóa lại';
    }
  };
}

function mountLibraryChrome() {
  const note = document.querySelector('.sidebar-bottom p'); if (note) note.textContent = 'Dự án lưu trên ổ đĩa. Trình duyệt giữ thêm bản nháp.';
  const header = document.querySelector('.dashboard .page-header');
  if (header && !header.querySelector('[data-action="machine-settings"]')) header.insertAdjacentHTML('beforeend', `<button class="button quiet machine-settings-button" data-action="machine-settings">${icon('settings')} Máy này</button>`);
  if (storageNotice && header) {
    const banner = document.createElement('div'); banner.className = 'storage-banner';
    const text = document.createElement('span'); text.textContent = storageNotice; banner.append(text);
    const close = document.createElement('button'); close.textContent = '×'; close.setAttribute('aria-label', 'Ẩn thông báo lưu trữ'); close.onclick = () => { storageNotice = ''; banner.remove(); }; banner.append(close); header.after(banner);
  }
}

function updateDiskStatus(id, message, kind) {
  if (project?.id !== id || page !== 'editor') return;
  const element = document.querySelector('#save-state'); if (element) { element.textContent = message; element.dataset.state = kind; element.title = 'Bản nháp trình duyệt và bản lưu trên ổ đĩa được giữ riêng.'; }
}

function preserveConflictingProject(owner, remote) {
  owner.id = makeId(); owner.title = `${owner.title} (bản cục bộ)`.slice(0, 200); owner.updatedAt = Date.now();
  if (!projects.includes(owner)) projects.unshift(owner);
  if (remote) { const index = projects.findIndex(item => item.id === remote.project.id); if (index >= 0) projects[index] = validateProject(remote.project); else projects.push(validateProject(remote.project)); }
  if (project === owner) { historyProjectId = owner.id; const title = document.querySelector('#project-title'); if (title) title.value = owner.title; const stageTitle = document.querySelector('#stage-title'); if (stageTitle) stageTitle.textContent = owner.title; }
  try { saveProjects(projects); saveDraft(owner, diskLibrary.state(owner.id)); } catch {}
  storageNotice = 'Có thay đổi ở phiên khác. Minh Âm Studio đã giữ bản trên ổ đĩa và bản chỉnh sửa cục bộ thành hai dự án riêng.';
  toast(storageNotice); if (page === 'home') home(); return owner;
}

async function initializeLibrary() {
  app.innerHTML = '<main class="library-loading"><strong>Minh Âm Studio</strong><p>Đang mở kho dự án trên máy…</p></main>';
  try { projects = await diskLibrary.initialize(projects); saveProjects(projects); }
  catch (error) { storageNotice = error.message; }
  storageNotice = [...new Set([storageNotice, cacheRecoveryNotice(), ...diskLibrary.notices].filter(Boolean))].join(' ');
  const requested = new URLSearchParams(location.search).get('project');
  const selected = requested && projects.find(item => item.id === requested);
  if (selected) openProject(selected); else home();
}

function projectCards(query = '') {
  const filtered = projects.filter(item => item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return `${filtered.map(item => `<article class="project-card"><button class="project-open" data-open="${escape(item.id)}" aria-label="Mở dự án ${escape(item.title)}"><div class="project-cover ${escape(item.template)}"><span class="project-type">${item.mode === 'karaoke' ? 'KARAOKE' : 'LYRIC VIDEO'}</span><div class="cover-orb"></div><span class="cover-title">${escape(item.title)}</span><span class="cover-play">${icon('play')}</span></div><div class="project-caption"><strong>${escape(item.title)}</strong><small>${escape(item.artist || 'Chưa có nghệ sĩ')} <span>· ${time(item.duration)}</span></small></div></button><button class="project-delete" data-delete-project="${escape(item.id)}" aria-label="Xóa dự án ${escape(item.title)}" title="Xóa dự án">${icon('trash')}</button></article>`).join('')}${!query ? `<button class="new-project-card" data-action="new"><span>${icon('plus')}</span><strong>Một câu chuyện mới</strong><small>Bắt đầu với bản nhạc của bạn</small></button>` : ''}${query && !filtered.length ? '<p class="muted">Không tìm thấy dự án phù hợp.</p>' : ''}`;
}

function catalogContent() {
  const templates = page === 'templates';
  const groups = [
    ['KIỂM TRA & SỬA', 'Đo lỗi, lọc nhiễu và ghép nhạc.', [
      ['analyze', 'Kiểm tra chất lượng', 'Đo nhiễu, hiss, dải tần, hum, clipping, stereo, spectrogram và chuẩn hóa âm lượng.', 'DSP local · không cần model', 'sparkle'],
      ['denoise', 'Lọc nhiễu', 'Giảm tiếng nền bằng bộ lọc phổ FFmpeg.', 'Không cần tải model', 'wave'],
      ['join', 'Nối nhạc', 'Ghép 2–8 file hoặc nối chéo bằng crossfade.', 'Không cần tải model', 'plus']
    ]],
    ['TÁCH STEM', 'Tính năng ONNX tùy chọn.', [
      ['vocals', 'Tách vocal', 'Giữ lại giọng hát, xuất WAV stereo.', 'Model ONNX · chạy local', 'music'],
      ['beat', 'Tách beat', 'Tạo bản nhạc nền từ drums, bass và nhạc cụ.', 'Model ONNX · chạy local', 'wave'],
      ['stems', 'Tách stems', 'Tách drums, bass, nhạc cụ và vocal thành 4 track.', 'Model ONNX · chạy local', 'layers']
    ]],
    ['LYRIC & VIDEO', 'Cắt short từ video đã xuất. Căn lời tự động dùng ONNX tùy chọn.', [
      ['align', 'Căn thời gian lời', 'Đưa lời một bài nhạc vào bộ căn Omni CTC.', 'Omni CTC · chạy local', 'sparkle'],
      ['short', 'Cắt short', 'Chọn 1–2 đoạn từ video MP4, crop 9:16 hoặc 1:1.', 'Video local · FFmpeg', 'play']
    ]]
  ];
  const toolCard = ([key, name, description, status, glyph]) => `<button class="tool-card" ${modelTool(key) ? 'disabled' : ''} ${key === 'short' ? 'data-action="shorts"' : `data-tool="${key}"`}><span class="quick-icon mint">${icon(glyph)}</span><h3>${name}</h3><p>${description}</p><span class="chip" data-tool-status="${key}">${modelTool(key) ? 'Đang kiểm tra ONNX…' : status}</span></button>`;
  const toolsHtml = groups.map(([title, note, items]) => `<section class="catalog-section"><div class="section-heading"><div><h2>${title}</h2><p>${note}</p></div></div><div class="catalog-grid">${items.map(toolCard).join('')}</div></section>`).join('');
  app.innerHTML = `${sidebar()}<main class="dashboard"><header class="page-header"><div class="breadcrumb">Workspace <span>/</span> ${templates ? 'Kho giao diện' : 'Công cụ'}</div><span class="chip">${templates ? `${lyricTemplates.length} phong cách khởi đầu` : 'Xử lý local · không tải âm thanh lên mạng'}</span></header><div class="catalog-heading"><div class="eyebrow">${templates ? 'FIND YOUR MOOD' : 'CREATIVE TOOLBOX'}</div><h1>${templates ? 'Một bản nhạc.<br>Nhiều sắc thái.' : 'Một workspace.<br>Đủ việc để làm.'}</h1><p class="muted">${templates ? 'Chọn phong cách để mở dự án mẫu và tùy chỉnh.' : 'Kiểm tra, xử lý âm thanh và cắt short trên máy này.'}</p></div>${templates ? `<div class="catalog-grid template-grid">${lyricTemplates.map(({ key, name, description }) => `<button class="template-card" data-template="${key}"><div class="template-art ${key}"><div class="cover-orb"></div><span>${name}</span></div><h3>${name} ${icon('arrow')}</h3><p>${description}</p></button>`).join('')}</div>` : `<div class="catalog-sections">${toolsHtml}</div>`}</main>`;
}

const modelTool = tool => tool === 'align' ? 'model' : ['vocals', 'beat', 'stems'].includes(tool) ? 'separationModel' : null;
const readModelHealth = () => api('/api/health').catch(() => null);

function catalog() {
  catalogContent(); mountLibraryChrome();
  if (page !== 'tools') return;
  const root = app.querySelector('main');
  readModelHealth().then(health => {
    if (!root.isConnected || page !== 'tools') return;
    for (const status of root.querySelectorAll('[data-tool-status]')) {
      const key = modelTool(status.dataset.toolStatus);
      if (!key) continue;
      const capability = modelCapability(health, key);
      status.textContent = capability.message;
      status.closest('button').disabled = !capability.ready;
    }
  });
}
const audioToolNames = { analyze: 'Kiểm tra chất lượng', vocals: 'Tách vocal', beat: 'Tách beat', denoise: 'Lọc nhiễu', stems: 'Tách stems', join: 'Nối nhạc' };

function openAlignmentFromTools() {
  const choices = projects.filter(item => item.audioAsset && item.lines?.length);
  if (!choices.length) { toast('Hãy tạo/mở dự án có file nhạc và lời, rồi dùng Căn lời AI trong trình chỉnh sửa.'); return; }
  const dialog = modal(`<header><div><div class="eyebrow">OMNI CTC · LOCAL</div><h2>Chọn dự án để căn lời</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><label class="control-label">Dự án<select id="align-project">${choices.map(item => `<option value="${escape(item.id)}">${escape(item.title)}</option>`).join('')}</select></label><p class="muted small-text">Lời trong dự án cần khớp thứ tự với bài hát. Sau khi chọn, ứng dụng mở phần căn lời hiện có để bạn chọn CPU/GPU và nghe kiểm tra kết quả.</p><footer><button class="button primary" id="open-align-project">Mở phần căn lời</button></footer>`);
  dialog.querySelector('#open-align-project').onclick = () => {
    const selected = projects.find(item => item.id === dialog.querySelector('#align-project').value);
    if (!selected) return;
    dialog.close(); openProject(selected);
    if (project === selected) alignmentDialog();
  };
}

function analysisReportHtml(report, fileName, originalUrl) {
  const metrics = report.metrics || {};
  const fixed = (value, unit = '', digits = 1) => Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : '—';
  const pct = value => Number.isFinite(value) ? `${value.toFixed(value >= 10 ? 0 : 2)}%` : '—';
  const khz = value => Number.isFinite(value) ? `${(value / 1000).toFixed(1)} kHz` : '—';
  const metric = (label, value) => `<div class="report-metric"><span>${label}</span><strong>${value}</strong></div>`;
  const channelLabel = ['mono', 'stereo', '5.1', '7.1'].includes(report.channelsText)
    ? report.channelsText
    : Number.isFinite(report.channels) ? `${report.channels} kênh` : '—';
  const rows = [
    metric('Peak / True peak', `${fixed(metrics.peakDb, ' dBFS')} / ${fixed(metrics.truePeakDb, ' dBFS')}`),
    metric('Loudness / LRA', `${fixed(metrics.lufs, ' LUFS')} / ${fixed(metrics.lra, ' LU')}`),
    metric('RMS / Crest', `${fixed(metrics.rmsDb, ' dBFS')} / ${fixed(metrics.crestDb, ' dB')}`),
    metric('Nhiễu nền / SNR', `${fixed(metrics.noiseFloorDb, ' dBFS')} / ${fixed(metrics.snrDb, ' dB')}`),
    metric('Hiss 10–20 kHz', fixed(metrics.hfFlatness, '', 2)),
    metric('Tỷ lệ HF', Number.isFinite(metrics.hfRatio) ? pct(metrics.hfRatio * 100) : '—'),
    metric('Dải tần trên', khz(metrics.hfCutoffHz)),
    metric('Độ phẳng phổ', fixed(metrics.spectralFlatness, '', 2)),
    metric('Hum', metrics.hum ? `${metrics.hum.frequency} Hz · ${fixed(metrics.hum.prominence, ' dB')}` : '—'),
    metric('Clipping', pct(metrics.clippingPercent)),
    metric('Transient / phút', fixed(metrics.clicksPerMinute, '', 0)),
    metric('Silence', fixed(metrics.silenceTotal, ' s')),
    metric('Tương quan L/R', fixed(metrics.stereoCorrelation, '', 2)),
    metric('DC offset', Number.isFinite(metrics.dcOffset) ? `${(metrics.dcOffset * 100).toFixed(3)}%` : '—'),
    metric('Định dạng nguồn', `${channelLabel} · ${fixed(report.sourceSampleRate, ' Hz', 0)}`),
    metric('Thời lượng nguồn', fixed(report.sourceDuration ?? report.duration, ' s', 0)),
    metric('Mẫu phổ đã phân tích', fixed(metrics.analyzedSeconds, ' s', 0))
  ].join('');
  const warnings = (report.warnings || []).map(warning => `<div class="report-warning ${escape(warning.level)}"><strong>${escape(warning.title)}</strong><p>${escape(warning.detail)}</p><small>${escape(warning.action)}</small></div>`).join('');
  const tone = report.verdict === 'Tốt' ? 'good' : report.verdict === 'Cần chú ý' ? 'warn' : 'danger';
  const suggested = Number.isFinite(metrics.lufs) && (metrics.lufs < -18 || metrics.lufs > -13) ? '-14' : 'keep';
  const masterPanel = `<div class="master-panel"><div class="master-heading"><div><strong>Chuẩn hóa âm lượng</strong><small>Giữ file gốc, tạo file mới đã xử lý true peak/loudness.</small></div><span class="chip">LOCAL · FFMPEG</span></div><div class="master-controls"><label class="control-label">Mục tiêu<select data-master-target><option value="keep" ${suggested === 'keep' ? 'selected' : ''}>Giữ loudness gần nhất · chỉ hạ đỉnh</option><option value="-14" ${suggested === '-14' ? 'selected' : ''}>-14 LUFS · YouTube/Spotify</option><option value="-16">-16 LUFS · Apple Music</option><option value="-23">-23 LUFS · Broadcast</option></select></label><label class="control-label">True peak<select data-master-tp><option value="-1.5" selected>-1.5 dBTP · khuyến nghị</option><option value="-1">-1.0 dBTP</option><option value="-2">-2.0 dBTP · an toàn</option></select></label><label class="control-label">Định dạng<select data-master-format><option value="wav24">WAV 24-bit</option><option value="wav16">WAV 16-bit</option><option value="wavFloat32">WAV Float32</option><option value="flac">FLAC 24-bit</option></select></label></div><p class="muted small-text">Hiện tại: ${fixed(metrics.truePeakDb, ' dBTP')} · ${fixed(metrics.lufs, ' LUFS')}. ${suggested === 'keep' ? 'Bản này đã ở mức loudness phù hợp; nên giữ loudness và chỉ hạ đỉnh.' : 'Có thể chọn mức loudness phù hợp nền tảng; limiter sẽ xử lý phần vượt trần.'} Limiter có thể hạ loudness nhẹ; xem trước/sau và nghe A/B.</p><div class="master-actions"><button class="button primary" type="button" data-master-run>Chuẩn hóa file này</button><span class="master-status" aria-live="polite"></span></div><div class="master-result"></div></div>`;
  return `<div class="audio-report"><div class="report-summary ${tone}"><div><span>KẾT QUẢ THAM KHẢO</span><strong>${escape(report.verdict)}</strong></div><div class="report-score">${report.score}<small>/100</small></div></div><div class="audio-tool-output audio-tool-source"><strong>File đang kiểm tra</strong><small>${escape(fileName)}</small><audio controls preload="none" src="${originalUrl}"></audio></div><div class="report-grid">${rows}</div><div class="report-warnings">${warnings}</div>${masterPanel}${report.spectrogram ? `<div class="report-spectrogram"><strong>Spectrogram${report.coverage?.spectrogram ? ` · ${fixed(report.coverage.spectrogram.end, " s", 0)} đầu` : ""}</strong><img src="${report.spectrogram}" alt="Spectrogram của file đang kiểm tra"><a class="button quiet small" download="spectrogram.png" href="${report.spectrogram}">Tải spectrogram</a></div>` : ''}<p class="muted small-text">${escape(report.disclaimer || '')}</p></div>`;
}

function wireMasterPanel(root, file) {
  const panel = root.querySelector('.master-panel');
  if (!panel) return;
  const button = panel.querySelector('[data-master-run]');
  const status = panel.querySelector('.master-status');
  const resultBox = panel.querySelector('.master-result');
  const number = (value, unit = '', digits = 1) => Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : '—';
  button.onclick = async () => {
    const targetValue = panel.querySelector('[data-master-target]').value;
    const truePeak = Number(panel.querySelector('[data-master-tp]').value);
    const preserve = targetValue === 'keep';
    let uploaded = null;
    button.disabled = true; button.textContent = 'Đang chuẩn bị…'; status.textContent = '';
    try {
      uploaded = await uploadMedia(file, { temporary: true });
      const job = await performJob('audio-tools', {
        tool: 'master', sourceId: uploaded.id, truePeak, format: panel.querySelector('[data-master-format]').value, ...(preserve ? { preserveLoudness: true } : { targetLufs: Number(targetValue) }), title: 'Chuẩn hóa âm lượng'
      });
      if (!job) { status.textContent = 'Chưa chuẩn hóa được. Xem hộp thoại tác vụ để biết lỗi.'; button.textContent = 'Chuẩn hóa file này'; return; }
      const output = job.result?.files?.find(item => item.key === 'master');
      const details = job.result?.master;
      if (!output || !details) { status.textContent = 'Không nhận được file kết quả.'; button.textContent = 'Chuẩn hóa file này'; return; }
      const before = details.before || {}; const after = details.after || {};
      const mode = details.targetLufs === null ? `Giữ loudness gần nhất · TP ${details.truePeak} dBTP` : `${details.targetLufs} LUFS · TP ${details.truePeak} dBTP`;
      const url = `/api/jobs/${job.id}/download?file=master&preview=1`;
      resultBox.innerHTML = `<div class="master-result-card"><div class="master-result-head"><div><strong>Đã chuẩn hóa</strong><small>${escape(output.format || 'WAV')} · ${escape(mode)}</small></div><span class="chip">${escape(details.normalization || 'done')}</span></div><audio controls preload="none" src="${url}"></audio><div class="master-compare"><div><span>Trước</span><strong>${number(before.truePeak, ' dBTP')} · ${number(before.lufs, ' LUFS')}</strong><small>LRA ${number(before.lra, ' LU')}</small></div><div><span>Sau</span><strong>${number(after.truePeak, ' dBTP')} · ${number(after.lufs, ' LUFS')}</strong><small>LRA ${number(after.lra, ' LU')}</small></div></div>${details.deviation ? `<p class="muted small-text">${details.withinTarget ? "Trong ngưỡng đo" : "Ngoài ngưỡng đo"} · Lệch loudness ${number(details.deviation.lufs, " LU")} · Lệch true peak ${number(details.deviation.truePeak, " dB")}</p>` : ""}<div class="master-actions"><a class="button primary small" href="/api/jobs/${job.id}/download?file=master" download="${escape(output.filename || 'Minh-Am-master.wav')}">Tải audio</a><small class="muted">Tải file này rồi thêm vào dự án thay cho bản gốc.</small></div></div>`;
      status.textContent = '';
      button.textContent = 'Chuẩn hóa lại';
      resultBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (error) {
      if (uploaded) api(`/api/media/${uploaded.id}`, { method: 'DELETE' }).catch(() => {});
      status.textContent = error.message;
      button.textContent = 'Chuẩn hóa file này';
    } finally {
      button.disabled = false;
    }
  };
}

async function audioToolDialog(tool) {
  const key = modelTool(tool);
  const health = key ? await readModelHealth() : null;
  if (key) {
    const capability = modelCapability(health, key);
    if (!capability.ready) { toast(capability.message); return; }
  }
  if (tool === 'align') { openAlignmentFromTools(); return; }
  const join = tool === 'join';
  const denoise = tool === 'denoise';
  const analyze = tool === 'analyze';
  const model = ['vocals', 'beat', 'stems'].includes(tool);
  const input = `<label class="control-label">${analyze ? 'File nhạc cần kiểm tra' : join ? 'File nhạc (2–8 file, theo thứ tự)' : 'File nhạc'}<input type="file" id="tool-files" accept="audio/*" ${join ? 'multiple required' : 'required'}></label>`;
  const options = analyze ? `<div class="form-notice">${icon('sparkle')} Phân tích DSP tham khảo: peak/true peak, LUFS/LRA, nhiễu nền/SNR, hiss tần cao, dải tần, hum, clipping, click, silence, stereo/phase và spectrogram. Sau khi phân tích có thể chuẩn hóa loudness/true peak ngay trong báo cáo. Không cần model; không gửi file lên mạng.</div>` : denoise ? `<label class="control-label">Mức giảm nhiễu <span id="tool-strength-label">50%</span><input id="tool-strength" type="range" min="0" max="100" step="5" value="50"><small class="muted">Theo dõi nền và làm mượt giảm phổ để hạn chế tiếng lách tách. Nghe A/B bản gốc với bản lọc; mức cao có thể làm mỏng cymbal và nhạc cụ.</small></label>` : join ? `<label class="control-label">Crossfade (giây)<input id="tool-crossfade" type="number" min="0" max="5" step="0.1" value="0"><small class="muted">0 giây nối liền; tối đa 5 giây chồng lấn giữa các bản.</small></label>` : model ? `<label class="control-label">Bộ xử lý<select id="tool-provider">${health.providers.map(provider => `<option value="${provider}">${provider === 'auto' ? 'Tự động · ưu tiên GPU rồi thử CPU' : provider === 'dml' ? 'GPU DirectML' : 'CPU'}</option>`).join('')}</select></label><p class="muted small-text">Model chạy trên máy này. Bài dài có thể cần nhiều RAM; kết quả là bản tách bằng AI và có thể còn lọt âm giữa các track.</p><p class="muted small-text">Tính năng ONNX tùy chọn chưa nghiệm thu.</p>` : '';
  const dialog = modal(`<header><div><div class="eyebrow">MINH ÂM STUDIO · ÂM THANH</div><h2>${audioToolNames[tool]}</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><form id="audio-tool-form">${input}${options}<div class="tool-result" aria-live="polite"></div><footer><button class="button quiet" type="button" data-close>Đóng</button><button class="button primary" type="submit" id="run-audio-tool">${analyze ? 'Phân tích file' : 'Bắt đầu xử lý'}</button></footer></form>`);
  const previewUrls = [];
  dialog.addEventListener('close', () => previewUrls.forEach(url => URL.revokeObjectURL(url)));
  dialog.querySelector('#tool-strength')?.addEventListener('input', event => { dialog.querySelector('#tool-strength-label').textContent = `${event.target.value}%`; });
  dialog.querySelector('#audio-tool-form').onsubmit = async event => {
    event.preventDefault();
    const button = dialog.querySelector('#run-audio-tool'); const files = [...dialog.querySelector('#tool-files').files];
    if (!files.length || (join && (files.length < 2 || files.length > 8))) { toast(join ? 'Chọn từ 2 đến 8 file nhạc.' : 'Chọn một file nhạc.'); return; }
    if (model) {
      const capability = modelCapability(await readModelHealth(), key);
      if (!capability.ready) { button.disabled = true; toast(capability.message); return; }
    }
    const oldLabel = button.textContent; const uploaded = []; button.disabled = true; button.textContent = 'Đang đưa file vào kho local…';
    try {
      for (const file of files) uploaded.push(await uploadMedia(file, { temporary: true }));
      const payload = { tool, ...(join ? { sourceIds: uploaded.map(file => file.id), crossfade: Number(dialog.querySelector('#tool-crossfade').value) } : { sourceId: uploaded[0].id }), ...(denoise ? { strength: Number(dialog.querySelector('#tool-strength').value) / 100 } : {}), ...(model ? { provider: dialog.querySelector('#tool-provider').value } : {}), title: audioToolNames[tool] };
      const job = await performJob('audio-tools', payload);
      if (analyze) {
        const report = job?.result?.report;
        if (!report) { button.disabled = false; button.textContent = oldLabel; return; }
        const result = dialog.querySelector('.tool-result');
        const original = URL.createObjectURL(files[0]); previewUrls.push(original);
        result.innerHTML = analysisReportHtml(report, files[0].name, original);
        wireMasterPanel(result, files[0]);
        result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        button.disabled = false;
        button.textContent = 'Phân tích file khác';
        return;
      }
      if (!job?.result?.files?.length) { button.disabled = false; button.textContent = oldLabel; return; }
      const result = dialog.querySelector('.tool-result');
      const original = denoise ? URL.createObjectURL(files[0]) : '';
      if (original) previewUrls.push(original);
      result.innerHTML = `${original ? `<div class="audio-tool-output audio-tool-source"><strong>Bản gốc</strong><small>${escape(files[0].name)}</small><audio controls preload="none" src="${original}"></audio></div>` : ''}${job.result.files.map(file => `<div class="audio-tool-output"><strong>${escape(file.filename)}</strong><small>${escape(file.format || 'WAV')} ${Number.isFinite(file.duration) ? `· ${time(file.duration)}` : ''}</small><audio controls preload="none" src="/api/jobs/${job.id}/download?file=${encodeURIComponent(file.key)}&preview=1"></audio><a class="button quiet small" href="/api/jobs/${job.id}/download?file=${encodeURIComponent(file.key)}" download="${escape(file.filename)}">Tải WAV</a></div>`).join('')}`;
      result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      button.disabled = false;
      button.textContent = 'Xử lý file khác';
    } catch (error) { await Promise.all(uploaded.map(file => api(`/api/media/${file.id}`, { method: 'DELETE' }).catch(() => {}))); toast(error.message); button.disabled = false; button.textContent = oldLabel; }
  };
}

function stop() { playing = false; audio.pause(); backgroundAudio.pause(); document.querySelector('#background-video')?.pause(); }
function releaseMedia() {
  stop(); audio.onloadedmetadata = null; audio.onerror = null; audio.removeAttribute('src'); audio.load();
  backgroundAudioUrl = ''; backgroundAudio.pause(); backgroundAudio.removeAttribute('src'); backgroundAudio.load();
  const video = document.querySelector('#background-video'); if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
  if (audioUrl && !sourceIsDemo) URL.revokeObjectURL(audioUrl);
  if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
  audioUrl = ''; backgroundUrl = ''; sourceIsDemo = false; engine.reset(); currentAudioFile = null; currentBackgroundFile = null; activeUploads = {};
}
function openProject(value) {
  timelineEditor?.destroy(); timelineEditor = null;
  clearTimeout(persistTimeout);
  releaseMedia(); project = value; currentTime = value.demo ? value.lines[0]?.start || 0 : 0; selectedLine = value.lines[0]?.id; page = 'editor';
  if (project.audioSource === 'demo') {
    sourceIsDemo = true; audioUrl = getDemoAudio(); audio.src = audioUrl; audio.currentTime = currentTime;
    project.duration = 64; project.audioName = 'Minh-Am-instrumental-mau.wav';
    project.visualizer = normalizeVisualizer(project.visualizer, project.duration);
    project.overlay = normalizeOverlay(project.overlay, project.duration);
    const demoSource = audioUrl;
    fetch(demoSource).then(response => response.blob()).then(blob => { if (audioUrl === demoSource && sourceIsDemo) return engine.waveform(blob); }).then(() => { if (page === 'editor' && audioUrl === demoSource) renderWaveform(); }).catch(() => {});
  }
    if (!sourceIsDemo && project.audioAsset) {
    audioUrl = `/api/media/${project.audioAsset}`; audio.src = audioUrl; audio.currentTime = currentTime;
    const source = audioUrl;
    fetch(source).then(response => { if (!response.ok) throw new Error('missing'); return response.blob(); }).then(blob => { if (audioUrl === source) return engine.waveform(blob); }).then(() => { if (page === 'editor' && audioUrl === source) renderWaveform(); }).catch(() => toast('Không tìm thấy nhạc trong kho local. Hãy chọn lại file nhạc.'));
  }
  if (project.backgroundAsset) backgroundUrl = `/api/media/${project.backgroundAsset}`;
  if (project.backgroundAudioAsset && project.backgroundAudioAsset !== project.audioAsset) {
    backgroundAudioUrl = `/api/media/${project.backgroundAudioAsset}`;
    backgroundAudio.src = backgroundAudioUrl; backgroundAudio.currentTime = currentTime;
    if (!audioUrl) {
      const source = backgroundAudioUrl;
      fetch(source).then(response => { if (!response.ok) throw new Error('missing'); return response.blob(); }).then(blob => { if (backgroundAudioUrl === source) return engine.waveform(blob); }).then(() => { if (page === 'editor' && backgroundAudioUrl === source) renderWaveform(); }).catch(() => {});
    }
  }
  timelineView = { zoom: 0, scrollLeft: 0, wordId: null, loop: { enabled: false, start: 0, end: project.duration } }; auditionEnd = null;
  editHistory.reset(project); historyProjectId = project.id;
  editor();
}

function editor() {
  timelineEditor?.destroy(); timelineEditor = null;
  const style = project.style;
  app.innerHTML = `<div class="editor"><header class="editor-header"><button class="icon-button" data-action="home" aria-label="Về trang dự án">${icon('arrow')}</button><a class="editor-brand" href="#" data-action="home">Minh Âm</a><div class="header-divider"></div><div class="project-heading"><input id="project-title" aria-label="Tên dự án" value="${escape(project.title)}"><small id="save-state">Đã lưu trên máy</small></div><span class="chip prototype-chip">BẢN DỰNG GIAO DIỆN</span><div class="header-spacer"></div><button class="button quiet" data-action="save">${icon('download')} Lưu dự án</button><button class="button quiet" data-action="shorts">${icon('play')} Cắt short</button><button class="button primary" data-action="export">Xuất ${icon('arrow')}</button></header><div class="editor-workspace"><aside class="inspector"><div class="panel-heading">${icon('settings')} Thiết kế khung hình</div><div class="panel-tabs"><button class="active" data-tab="text" title="Chữ">Chữ</button><button data-tab="scene" title="Hình nền">Nền</button><button data-tab="overlay" title="Lớp phủ">Lớp</button><button data-tab="wave" title="Sóng">Sóng</button><button data-tab="info" title="Dự án">Dự án</button></div><div id="inspector-content"></div><div class="engine-note">${icon('sparkle')}<div><strong>Không gian thử nghiệm</strong><p>Timing mẫu chưa qua AI. Bạn có thể sửa từng câu bên dưới.</p></div></div></aside><section class="stage-column"><div class="stage-top"><span class="eyebrow">LIVE PREVIEW</span><span class="stage-format">1920 × 1080 <span>·</span> 16:9</span></div><div class="stage-wrap"><div id="stage" class="stage ${escape(project.template)}"><div class="landscape"><img class="background-image" data-layer="a" alt=""><img class="background-image" data-layer="b" alt=""><div class="sun"></div><div class="mountain mountain-back"></div><div class="mountain mountain-front"></div><div class="landscape-grain"></div></div><div id="background-shade"></div><div class="stage-song"><span>NOW PLAYING</span><strong id="stage-title">${escape(project.title)}</strong><small>${escape(project.artist)}</small></div><div id="preview-lyric" class="preview-lyric"></div><div id="visualizer" class="visualizer">${Array.from({ length: 48 }, (_, index) => `<i style="--height:${6 + Math.sin(index * 1.7) ** 2 * 24}px;--delay:${index * -.13}s"></i>`).join('')}</div><div class="stage-overlay" hidden><img alt=""><span></span></div><div class="stage-watermark">Minh Âm M.I</div></div></div><div class="transport"><span class="chip">${audioUrl || backgroundAudioUrl ? 'Âm thanh đã kết nối' : 'Phát thử timing · chưa có âm thanh'}</span><div class="transport-controls"><button class="icon-button" data-action="restart" aria-label="Về đầu">↤</button><button class="play-button" data-action="play" aria-label="Phát hoặc tạm dừng">${icon(playing ? 'pause' : 'play')}</button><span id="transport-time">${time(currentTime)} <span>/ ${time(project.duration)}</span></span></div><label class="volume">${icon('music')}<input id="volume" type="range" min="0" max="1" step="0.01" value="${volume}" aria-label="Âm lượng"></label></div><section class="timeline"><div class="timeline-toolbar"><div><strong>Timeline</strong><span class="chip">Timing theo câu</span></div><button class="button quiet small" data-action="add-line">${icon('plus')} Thêm câu</button></div><div class="timeline-scroll"><div class="ruler"><span>THỜI GIAN</span><div id="seek-area">${Array.from({ length: 8 }, (_, index) => `<span>${time(project.duration * index / 7)}</span>`).join('')}<div id="playhead"></div></div></div><div class="track"><label>${icon('music')} Nhạc</label><div class="audio-track">${Array.from({ length: 145 }, (_, index) => `<i style="height:${12 + Math.sin(index * 4.7) ** 2 * 34}px"></i>`).join('')}<span>${escape(project.audioName || 'Sóng minh họa — thêm nhạc để nghe thử')}</span></div></div><div class="track"><label>Aa Lời hát</label><div class="lyrics-track" id="lyrics-track"></div></div><div class="track"><label>${icon('layers')} Hình nền</label><div class="background-track">${escape(project.backgroundName || 'Phong cảnh Aurora · hình nền dựng bằng CSS')}<span id="background-track-note"></span></div></div></div><div class="timeline-foot"><span>Nhấp thước thời gian để tua · Nhấp câu để sửa</span><span>SPACE <span>Phát / Dừng</span></span></div></section></section><aside class="lyrics-panel"><div class="panel-heading">${icon('file')} Lời & thời gian <span id="line-count">${project.lines.length}</span></div><div class="lyrics-status"><span></span> ${project.demo ? 'Lời và timing minh họa' : 'Timing thủ công · chưa qua AI'}</div><div id="line-list"></div><button class="button quiet full" data-action="add-line">${icon('plus')} Thêm câu lời</button><div class="lyrics-footer">Nhập thời gian theo giây.<br>File nhạc và ảnh cần chọn lại khi mở dự án.</div></aside></div></div>`;
  document.querySelector('.landscape').insertAdjacentHTML('afterbegin', '<video id="background-video" muted loop playsinline preload="auto"></video>');
  document.querySelector('#background-video').addEventListener('loadedmetadata', () => syncBackgroundVideo(currentTime, playing));
  mountEditorControls(); renderInspector(inspectorTab); renderLines(); applyStyle(); updatePlayback();
}

function slider(label, key, min, max, suffix = '%', step = '') {
  return `<label class="control-label">${label}<output id="out-${key}">${escape(project.style[key])}${suffix}</output><input type="range" data-style="${key}" min="${min}" max="${max}" ${step ? `step="${step}" ` : ''}value="${escape(project.style[key])}"></label>`;
}
function renderInspector(tab) {
  if (tab === 'overlay') { renderOverlayInspector(); return; }
  renderInspectorContent(tab); renderFontPicker();
  if (tab === 'info') {
    const notes = document.querySelectorAll('#inspector-content p');
    if (notes[1]) notes[1].textContent = 'Chọn Karaoke để tô lời theo timing từng từ. Căn lời AI sẽ tạo timing; bạn vẫn có thể sửa thủ công.';
    const controls = [['audio', 'Nhạc'], ['background', 'Âm thanh video nền']].map(([track, label]) =>
      `<label class="control-label">${label}<output id="mix-${track}-value"></output><input id="mix-${track}" type="range" min="0" max="100" data-track-volume="${track}"></label>`);
    document.querySelector('#inspector-content').insertAdjacentHTML('beforeend',
      `<div class="inspector-section"><div class="eyebrow">ÂM LƯỢNG TỪNG TRACK</div>${controls.join('')}</div>`);
    updateTrackMutes();
  }
  if (tab === 'wave' && ['ring', 'multiRing', 'radial', 'circularBars', 'spiral'].includes(project.visualizer.type)) document.querySelector('[data-wave="size"]').closest('label').style.display = 'none';
}

function renderInspectorContent(tab) {
  inspectorTab = tab;
  if (tab === 'wave') { renderWaveInspector(); return; }
  if (tab === 'scene') { renderSceneInspector(); return; }
  const videoAudioPanel = tab === 'scene' && project.backgroundType === 'video' && project.backgroundAsset ? (() => {
    const separate = Boolean(project.backgroundAudioAsset && project.backgroundAudioAsset !== project.audioAsset);
    const usingMain = project.audioFromBackground === project.backgroundAsset && Boolean(project.audioAsset);
    return `<div class="inspector-section"><div class="eyebrow">ÂM THANH VIDEO</div><p class="muted small-text">${usingMain ? 'Đang dùng âm thanh của video này làm track Nhạc.' : separate ? 'Track âm thanh video đang tách riêng. Bật/tắt ở track Hình nền.' : 'Trích âm thanh của video để làm nhạc chính, căn lời và xuất MP4.'}</p><button class="button quiet full" data-action="video-audio" ${usingMain ? 'disabled' : ''}>${icon('music')} ${usingMain ? 'Đang dùng âm thanh video' : separate ? 'Dùng âm thanh video làm nhạc chính' : 'Lấy âm thanh từ video nền'}</button></div>`;
  })() : '';
  document.querySelectorAll('[data-tab]').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
  document.querySelector('#inspector-content').innerHTML = tab === 'text' ? `<div class="inspector-section"><div class="eyebrow">KIỂU CHỮ</div><label class="control-label">Phông chữ<select disabled><option>Segoe UI / Hệ thống</option></select></label>${slider('Cỡ chữ', 'fontSize', 20, 76, 'px')}<div class="color-row"><label>Màu chữ<input type="color" data-style="color" value="${escape(project.style.color)}"></label><label>Màu nhấn<input type="color" data-style="accent" value="${escape(project.style.accent)}"></label></div>${slider('Độ hiện chữ', 'opacity', 0, 100)}<label class="control-label">Kiểu chạy chữ<select data-style="lyricAnimation">${lyricAnimations.map(type => `<option value="${type}" ${project.style.lyricAnimation === type ? 'selected' : ''}>${lyricAnimationLabels[type]}</option>`).join('')}</select></label><p class="muted small-text">Áp dụng cho preview và video xuất. Kiểu Karaoke cần timing từng từ; câu chưa có từ sẽ dùng mờ dần.</p></div><div class="inspector-section"><div class="eyebrow">BỐ CỤC & HIỆU ỨNG</div><label class="control-label">Vị trí lời<select data-style="position">${[['top', 'Phía trên'], ['center', 'Chính giữa'], ['bottom', 'Phía dưới']].map(([value, label]) => `<option value="${value}" ${value === project.style.position ? 'selected' : ''}>${label}</option>`).join('')}</select></label>${slider('Dịch ngang', 'lyricOffsetX', -25, 25)}${slider('Dịch dọc', 'lyricOffsetY', -25, 25)}<button type="button" class="button quiet small full" data-action="reset-lyric-position">Đặt lại vị trí</button><p class="muted small-text">Kéo trực tiếp dòng chữ trên khung để đặt vị trí. Dương là sang phải/xuống dưới.</p>${[['uppercase', 'IN HOA'], ['glow', 'Phát sáng chữ'], ['visualizer', 'Sóng nhạc minh họa']].map(([key, label]) => `<label class="switch-row">${label}<input type="checkbox" data-style="${key}" ${project.style[key] ? 'checked' : ''}><span class="switch"></span></label>`).join('')}</div>` : tab === 'scene' ? `<div class="inspector-section"><div class="eyebrow">NGUỒN HÌNH NỀN</div><button class="upload-area" data-action="background">${icon('plus')} Chọn ảnh hoặc video</button><p class="muted small-text">${escape(project.backgroundName || 'Ảnh PNG/JPG/WebP/GIF hoặc video MP4/WebM · video nền tắt tiếng và lặp trong preview/xuất MP4.')}</p>${slider('Độ tối nền', 'backgroundDim', 0, 90)}<label class="control-label">Mẫu nền<select id="theme-select">${lyricTemplates.map(({ key, name }) => `<option value="${key}" ${project.template === key ? 'selected' : ''}>${name}</option>`).join('')}</select></label><button class="button quiet full" data-action="reset-background">Dùng lại nền mẫu</button>${videoAudioPanel}</div>` : `<div class="inspector-section"><div class="eyebrow">THÔNG TIN DỰ ÁN</div><label class="control-label">Nghệ sĩ<input id="artist" value="${escape(project.artist)}"></label><label class="control-label">Chế độ<select id="mode">${['lyric', 'karaoke'].map(mode => `<option value="${mode}" ${project.mode === mode ? 'selected' : ''}>${mode === 'lyric' ? 'Video Lyric' : 'Karaoke'}</option>`).join('')}</select></label><button class="upload-area" data-action="audio">${icon('music')} Chọn file nhạc</button><p class="muted small-text">${escape(project.audioName || 'Chưa chọn file nhạc')}</p><p class="muted small-text">Bản này đổi nhãn chế độ; tô lời karaoke từng từ sẽ được bổ sung sau.</p></div>`;
}

function mountEditorControls() {
  const history = document.createElement('button'); history.className = 'icon-button backup-button'; history.dataset.action = 'backups'; history.title = 'Bản lưu và khôi phục'; history.setAttribute('aria-label', 'Bản lưu và khôi phục'); history.innerHTML = icon('clock');
  document.querySelector('.header-spacer').before(history);
  document.querySelector('.project-heading').insertAdjacentHTML('afterend', '<div class="history-controls"><button class="icon-button" data-action="undo" aria-label="Hoàn tác" title="Hoàn tác (Ctrl+Z)">↶</button><button class="icon-button" data-action="redo" aria-label="Làm lại" title="Làm lại (Ctrl+Shift+Z / Ctrl+Y)">↷</button></div>');
  updateHistoryButtons();
  const state = diskLibrary.state(project.id); updateDiskStatus(project.id, state?.dirty ? 'Đã giữ bản trình duyệt · chờ ghi ổ đĩa' : state?.revision ? 'Đã lưu trên ổ đĩa' : 'Chưa ghi vào kho trên ổ đĩa', state?.dirty || !state?.revision ? 'pending' : 'saved');
  document.querySelector('.prototype-chip').textContent = 'LOCAL ENGINE · v0.3';
  document.querySelector('.header-spacer').insertAdjacentHTML('afterend', `<button class="button quiet" data-action="align" disabled>${icon('sparkle')} Căn lời AI</button>`);
  const alignButton = document.querySelector('[data-action="align"]');
  const engineTitle = document.querySelector('.engine-note strong');
  const engineNote = document.querySelector('.engine-note p');
  engineTitle.textContent = project.alignment ? 'Đã căn bằng Omni 300M' : 'Timing thủ công';
  readModelHealth().then(health => {
    if (!alignButton.isConnected) return;
    const capability = modelCapability(health, 'model');
    alignButton.disabled = !capability.ready;
    alignButton.title = capability.message;
    engineNote.textContent += ' ' + capability.message;
  });
  document.querySelector('.engine-note p').textContent = project.alignment ? `${project.alignment.reviewCount} từ cần nghe kiểm tra. Có thể sửa thời gian từng từ.` : 'Chọn câu hoặc từ để sửa thời gian thủ công.';
  document.querySelector('.lyrics-status').textContent = project.alignment ? `${project.alignment.engine} · ${project.alignment.reviewCount} từ cần kiểm tra` : 'Timing thủ công / minh họa · chưa qua AI';
  document.querySelector('.lyrics-footer').textContent = 'Nhạc và ảnh đã tải sẽ lưu trong kho local của Minh Âm Studio. Chọn từng câu để sửa thời gian từng từ.';
  document.querySelector('.lyrics-status').insertAdjacentHTML('afterend', '<div class="sentence-actions"><button class="button quiet small" data-action="split-sentence">Tách câu</button><button class="button quiet small" data-action="merge-sentence">Gộp câu sau</button></div>');
  document.querySelector('.stage-format').outerHTML = `<label class="format-picker"><span id="resolution-label"></span><select id="aspect-ratio" aria-label="Tỉ lệ khung hình">${['16:9', '9:16', '1:1'].map(ratio => `<option ${project.aspectRatio === ratio ? 'selected' : ''}>${ratio}</option>`).join('')}</select></label>`;
  document.querySelector('.transport').insertAdjacentHTML('afterbegin', `<button class="button quiet small audio-picker" data-action="audio">${icon('music')} ${audioUrl ? 'Đổi nhạc' : 'Thêm nhạc'}</button><button class="button quiet small audio-picker" data-action="audio-source">${icon('folder')} Từ Nguồn nhạc</button>`);
  if (sourceIsDemo) document.querySelector('.transport>.chip').textContent = 'Instrumental tổng hợp · không có giọng hát';
  const container = document.querySelector('#visualizer');
  container.replaceChildren(document.createElement('canvas'));
  const circularWave = ['ring', 'multiRing', 'radial', 'circularBars', 'spiral'].includes(project.visualizer.type);
  container.firstChild.width = circularWave ? 700 : 1000; container.firstChild.height = circularWave ? 700 : 320;
  document.querySelector('.lyrics-panel > [data-action="add-line"]').insertAdjacentHTML('afterend', '<button class="button quiet full subtitle-download" data-action="export-srt">SUB · Tải phụ đề .SRT</button>');
  document.querySelector('.background-track').closest('.track').insertAdjacentHTML('afterend', `<div class="track wave-track"><label><button data-tab="wave">${icon('wave')} Sóng</button></label><div id="wave-track-lane"><div id="wave-clip" role="button" tabindex="0" aria-label="Chỉnh lớp sóng nhạc"><span class="trim-handle" data-trim="start" role="slider" tabindex="0" aria-label="Điểm bắt đầu sóng"></span><span id="wave-clip-title"></span><span class="trim-handle" data-trim="end" role="slider" tabindex="0" aria-label="Điểm kết thúc sóng"></span></div></div></div>`);
  document.querySelector('#wave-clip').addEventListener('click', () => renderInspector('wave'));
  document.querySelector('#wave-clip').addEventListener('keydown', event => {
    if (event.target.dataset.trim && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault(); const key = event.target.dataset.trim; const delta = event.key === 'ArrowLeft' ? -.1 : .1;
      changeWaveTiming(key, project.visualizer[key] + delta); renderInspector('wave'); scheduleSave();
    } else if (event.key === 'Enter') renderInspector('wave');
  });
  document.querySelector('#wave-clip').addEventListener('pointerdown', startWaveDrag);
  document.querySelector('.wave-track').insertAdjacentHTML('afterend', `<div class="track overlay-layer-track"><label>${icon('file')} Lớp phủ</label><div id="overlay-track-lane"><button type="button" class="overlay-track-empty" id="overlay-track-empty" data-tab="overlay">Chưa bật · mở tab Lớp phủ</button><div id="overlay-clip" role="button" tabindex="0" aria-label="Chỉnh thời gian lớp phủ" hidden><span class="overlay-handle" data-overlay-trim="start" role="slider" tabindex="0" aria-label="Bắt đầu lớp phủ"></span><span id="overlay-clip-title"></span><span class="overlay-handle" data-overlay-trim="end" role="slider" tabindex="0" aria-label="Kết thúc lớp phủ"></span></div></div></div>`);
  document.querySelector('#overlay-clip').addEventListener('click', () => renderInspector('overlay'));
  document.querySelector('#overlay-clip').addEventListener('keydown', event => {
    if (event.target.dataset.overlayTrim && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault(); const key = event.target.dataset.overlayTrim; const delta = event.key === 'ArrowLeft' ? -.1 : .1;
      changeOverlayTime(key, project.overlay[key] + delta); if (inspectorTab === 'overlay') renderOverlayInspector();
    } else if (event.key === 'Enter') renderInspector('overlay');
  });
  document.querySelector('#overlay-clip').addEventListener('pointerdown', startOverlayDrag);
  stageObserver?.disconnect();
  stageObserver = new ResizeObserver(fitStage); stageObserver.observe(document.querySelector('.stage-wrap'));
  document.querySelector('#preview-lyric').addEventListener('pointerdown', startLyricDrag);
  document.querySelector('.stage-overlay').addEventListener('pointerdown', startOverlayDragStage);
  renderWaveform(); updateWaveTrack(); updateOverlayTrack(); fitStage();
  timelineEditor = new TimelineEditor({
    getProject: () => project, getTime: () => currentTime,
    getPeaks: () => engine.waveformPeaks || engine.peaks,
    getSelection: () => ({ lineId: selectedLine, wordId: timelineView.wordId }),
    selectWord: (lineId, wordId) => { selectedLine = lineId; timelineView.wordId = wordId; },
    auditionWord, pause: stop, preview: updatePlayback, refresh: () => { renderLines(); updatePlayback(); scheduleSave(); },
    commit: group => { renderLines(); updatePlayback(); scheduleSave(group); },
    notify: toast, showShortcuts, onLoopChange: () => { auditionEnd = null; }
  }, timelineView);
  mountTrackMutes(); updateTrackMutes();
}

function fitStage() {
  const stage = document.querySelector('#stage'); const wrap = document.querySelector('.stage-wrap');
  if (!stage || !wrap) return;
  const [width, height] = project.aspectRatio.split(':').map(Number);
  const availableHeight = Math.max(120, wrap.clientHeight);
  stage.style.width = `${Math.min(wrap.clientWidth, availableHeight * width / height)}px`;
  stage.style.aspectRatio = `${width} / ${height}`;
  stage.dataset.ratio = project.aspectRatio;
  document.querySelector('#resolution-label').textContent = project.aspectRatio === '9:16' ? '1080 × 1920' : project.aspectRatio === '1:1' ? '1080 × 1080' : '1920 × 1080';
}

function updateWaveTrack() {
  const clip = document.querySelector('#wave-clip'); if (!clip) return;
  const settings = project.visualizer;
  clip.style.left = `${settings.start / project.duration * 100}%`;
  clip.style.width = `${(settings.end - settings.start) / project.duration * 100}%`;
  clip.classList.toggle('muted-wave', !project.style.visualizer);
  document.querySelector('#wave-clip-title').textContent = `${waveName(settings.type)} · ${settings.start.toFixed(1)}–${settings.end.toFixed(1)}s`;
  for (const key of ['start', 'end']) {
    const handle = clip.querySelector(`[data-trim="${key}"]`);
    handle.setAttribute('aria-valuemin', '0'); handle.setAttribute('aria-valuemax', String(project.duration)); handle.setAttribute('aria-valuenow', String(settings[key]));
  }
}

function renderBackgroundTrack() {
  const track = document.querySelector('.background-track'); if (!track) return;
  const slides = backgroundSlideTimeline(project);
  if (!slides.length) {
    track.classList.remove('has-slides');
    track.replaceChildren(document.createTextNode(project.backgroundName || 'Phong cảnh Aurora · hình nền dựng bằng CSS'));
    const note = document.createElement('span'); note.id = 'background-track-note'; track.append(note);
    updateTrackMutes();
    return;
  }
  track.classList.add('has-slides');
  track.innerHTML = slides.map((slide, index) => `<button type="button" class="background-segment" data-background-start="${slide.start}" style="left:${slide.start / project.duration * 100}%;width:${Math.max(.8, (slide.end - slide.start) / project.duration * 100)}%" title="${escape(slide.name || `Ảnh ${index + 1}`)} · ${time(slide.start)}–${time(slide.end)}"><span>${index + 1}</span>${escape(slide.name || `Ảnh ${index + 1}`)}</button>`).join('');
  updateBackgroundTrackTime();
}

function updateBackgroundTrackTime() {
  const track = document.querySelector('.background-track'); if (!track) return;
  track.querySelectorAll('[data-background-start]').forEach(button => {
    const start = Number(button.dataset.backgroundStart);
    const next = Number(button.nextElementSibling?.dataset.backgroundStart ?? project.duration);
    button.classList.toggle('active', currentTime >= start && currentTime < Math.max(start + .01, next));
  });
}

function mountTrackMutes() {
  const audioLabel = document.querySelector('.audio-track')?.closest('.track')?.querySelector('label');
  const backgroundLabel = document.querySelector('.background-track')?.closest('.track')?.querySelector('label');
  if (audioLabel && !audioLabel.querySelector('[data-mute-track]')) audioLabel.insertAdjacentHTML('beforeend', '<button type="button" class="track-mute" data-mute-track="audio"></button>');
  if (backgroundLabel && !backgroundLabel.querySelector('[data-mute-track]')) backgroundLabel.insertAdjacentHTML('beforeend', '<button type="button" class="track-mute" data-mute-track="background"></button>');
}

function updateTrackMutes() {
  const audioButton = document.querySelector('[data-mute-track="audio"]');
  const backgroundButton = document.querySelector('[data-mute-track="background"]');
  const hasBackground = Boolean(project.backgroundAudioAsset && project.backgroundAudioAsset !== project.audioAsset);
  const apply = (button, hasAudio, muted, label) => {
    if (!button) return;
    button.hidden = !hasAudio; button.disabled = !hasAudio;
    button.classList.toggle('is-muted', muted);
    button.setAttribute('aria-pressed', String(!muted));
    button.setAttribute('aria-label', `${muted ? 'Bật' : 'Tắt'} tiếng ${label}`);
    button.title = `${muted ? 'Bật' : 'Tắt'} tiếng ${label}`;
    button.innerHTML = icon(muted ? 'speakerOff' : 'speaker');
  };
  apply(audioButton, Boolean(project.audioAsset), project.audioMuted, 'track Nhạc');
  apply(backgroundButton, hasBackground, project.backgroundMuted, 'âm thanh video nền');
  const hasAudio = Boolean(project.audioAsset || audioUrl);
  engine.setTrackGains(mixTrackGains(
    hasAudio && !project.audioMuted ? project.audioVolume : 0,
    hasBackground && !project.backgroundMuted ? project.backgroundVolume : 0
  ));
  for (const [track, available] of [['audio', hasAudio], ['background', hasBackground]]) {
    const input = document.querySelector(`#mix-${track}`);
    if (!input) continue;
    input.disabled = !available;
    input.value = project[`${track}Volume`];
    document.querySelector(`#mix-${track}-value`).textContent = `${input.value}%`;
  }
  const note = document.querySelector('#background-track-note');
  if (note) note.textContent = hasBackground ? ' · có track âm thanh riêng' : project.backgroundAsset && project.audioFromBackground === project.backgroundAsset ? ' · âm thanh dùng ở track Nhạc' : '';
}

function waveName(type) { return { bars: 'Thanh phổ', mirror: 'Đối xứng', line: 'Đường sóng mượt', ring: 'Vòng tròn', spectrum: 'Equalizer màu', multiRing: 'Vòng đa tầng', radial: 'Tia tròn', particles: 'Sóng hạt sáng', oscilloscope: 'Dao động mềm', blocks: 'Khối LED', dots: 'Ma trận điểm', circularBars: 'Vòng cột', ribbon: 'Dải lụa', spiral: 'Xoắn ốc' }[type] || type; }

function changeWaveTiming(key, value) {
  const settings = project.visualizer;
  settings[key] = Math.round(Math.max(key === 'end' ? settings.start + .1 : 0, Math.min(key === 'start' ? settings.end - .1 : project.duration, value)) * 100) / 100;
  updateWaveTrack(); updatePlayback();
}

function applyLyricPosition() {
  const lyric = document.querySelector('#preview-lyric'); if (lyric) applyLyricLayout(lyric, project.style);
}

function startLyricDrag(event) {
  if (event.button !== 0 || !project) return;
  const lyric = event.currentTarget;
  if (!lyric.textContent.trim()) return;
  event.preventDefault();
  const stage = document.querySelector('#stage'); const bounds = stage.getBoundingClientRect();
  const initial = { x: Number(project.style.lyricOffsetX) || 0, y: Number(project.style.lyricOffsetY) || 0 };
  const start = { x: event.clientX, y: event.clientY };
  lyric.setPointerCapture(event.pointerId); let moved = false;
  const move = movement => {
    const x = initial.x + (movement.clientX - start.x) / Math.max(1, bounds.width) * 100;
    const y = initial.y + (movement.clientY - start.y) / Math.max(1, bounds.height) * 100;
    project.style.lyricOffsetX = Math.max(-25, Math.min(25, +x.toFixed(1)));
    project.style.lyricOffsetY = Math.max(-25, Math.min(25, +y.toFixed(1)));
    moved = true; applyLyricPosition(); updatePlayback();
  };
  const finish = () => {
    lyric.removeEventListener('pointermove', move); lyric.removeEventListener('pointerup', finish); lyric.removeEventListener('pointercancel', finish);
    if (!moved) return;
    if (inspectorTab === 'text') renderInspector('text');
    scheduleSave();
  };
  lyric.addEventListener('pointermove', move); lyric.addEventListener('pointerup', finish); lyric.addEventListener('pointercancel', finish);
}

function startWaveDrag(event) {
  if (event.button !== 0) return;
  event.preventDefault();
  const clip = event.currentTarget; clip.setPointerCapture(event.pointerId);
  const key = event.target.dataset.trim;
  const startX = event.clientX; const initial = { ...project.visualizer };
  const bounds = document.querySelector('#wave-track-lane').getBoundingClientRect();
  const move = movement => {
    const delta = (movement.clientX - startX) / bounds.width * project.duration;
    if (key) changeWaveTiming(key, initial[key] + delta);
    else {
      const start = Math.max(0, Math.min(project.duration - (initial.end - initial.start), initial.start + delta));
      project.visualizer.start = start; project.visualizer.end = start + initial.end - initial.start; updateWaveTrack(); updatePlayback();
    }
  };
  const finish = () => {
    clip.removeEventListener('pointermove', move); clip.removeEventListener('pointerup', finish); clip.removeEventListener('pointercancel', finish);
    renderInspector('wave'); scheduleSave();
  };
  clip.addEventListener('pointermove', move); clip.addEventListener('pointerup', finish); clip.addEventListener('pointercancel', finish);
}

function updateOverlayTrack() {
  const clip = document.querySelector('#overlay-clip'); const empty = document.querySelector('#overlay-track-empty'); if (!clip) return;
  const overlay = project.overlay; const active = overlay.type !== 'none';
  clip.hidden = !active; if (empty) empty.hidden = active;
  if (!active) return;
  const duration = Math.max(.1, project.duration);
  clip.style.left = `${Math.max(0, Math.min(100, overlay.start / duration * 100))}%`;
  clip.style.width = `${Math.max(.5, Math.min(100, (overlay.end - overlay.start) / duration * 100))}%`;
  const title = document.querySelector('#overlay-clip-title');
  if (title) title.textContent = `${overlay.type === 'text' ? 'Văn bản' : 'Ảnh/logo'} · ${overlay.start.toFixed(1)}–${overlay.end.toFixed(1)}s`;
  for (const key of ['start', 'end']) {
    const handle = clip.querySelector(`[data-overlay-trim="${key}"]`);
    if (handle) { handle.setAttribute('aria-valuemin', '0'); handle.setAttribute('aria-valuemax', String(project.duration)); handle.setAttribute('aria-valuenow', String(overlay[key])); }
  }
}

function setOverlayTime(key, value) {
  const overlay = project.overlay; const duration = project.duration;
  const rounded = Math.round(Number(value) * 10) / 10;
  if (!Number.isFinite(rounded)) return;
  if (key === 'start') overlay.start = Math.max(0, Math.min(overlay.end - .1, rounded));
  else overlay.end = Math.min(duration, Math.max(overlay.start + .1, rounded));
  applyStyle(); updatePlayback();
}

function changeOverlayTime(key, value) { setOverlayTime(key, value); scheduleSave(); }

function startOverlayDrag(event) {
  if (event.button !== 0) return;
  const clip = event.currentTarget; if (clip.hidden) return;
  event.preventDefault(); event.stopPropagation();
  const lane = document.querySelector('#overlay-track-lane'); const bounds = lane.getBoundingClientRect();
  const key = event.target.dataset.overlayTrim; const startX = event.clientX;
  const initial = { start: project.overlay.start, end: project.overlay.end };
  clip.setPointerCapture(event.pointerId);
  const move = movement => {
    const delta = (movement.clientX - startX) / Math.max(1, bounds.width) * project.duration;
    if (key === 'start') setOverlayTime('start', initial.start + delta);
    else if (key === 'end') setOverlayTime('end', initial.end + delta);
    else {
      const length = initial.end - initial.start;
      const start = Math.max(0, Math.min(project.duration - length, initial.start + delta));
      project.overlay.start = +start.toFixed(1); project.overlay.end = +(start + length).toFixed(1);
      applyStyle(); updatePlayback();
    }
  };
  const finish = () => {
    clip.removeEventListener('pointermove', move); clip.removeEventListener('pointerup', finish); clip.removeEventListener('pointercancel', finish);
    if (inspectorTab === 'overlay') renderOverlayInspector();
    scheduleSave();
  };
  clip.addEventListener('pointermove', move); clip.addEventListener('pointerup', finish); clip.addEventListener('pointercancel', finish);
}

function startOverlayDragStage(event) {
  if (event.button !== 0 || !project) return;
  const element = event.currentTarget; if (element.hidden || project.overlay.type === 'none') return;
  event.preventDefault();
  const stage = document.querySelector('#stage'); const bounds = stage.getBoundingClientRect();
  const initial = { x: project.overlay.x, y: project.overlay.y }; const start = { x: event.clientX, y: event.clientY };
  element.setPointerCapture(event.pointerId); let moved = false;
  const move = movement => {
    project.overlay.x = Math.max(0, Math.min(100, +(initial.x + (movement.clientX - start.x) / Math.max(1, bounds.width) * 100).toFixed(1)));
    project.overlay.y = Math.max(0, Math.min(100, +(initial.y + (movement.clientY - start.y) / Math.max(1, bounds.height) * 100).toFixed(1)));
    moved = true; syncOverlay(stage, project, currentTime);
  };
  const finish = () => {
    element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', finish); element.removeEventListener('pointercancel', finish);
    if (!moved) return;
    if (inspectorTab === 'overlay') renderOverlayInspector();
    scheduleSave();
  };
  element.addEventListener('pointermove', move); element.addEventListener('pointerup', finish); element.addEventListener('pointercancel', finish);
}

function renderSceneInspector() {
  document.querySelectorAll('[data-tab]').forEach(button => button.classList.toggle('active', button.dataset.tab === 'scene'));
  const slides = backgroundSlideTimeline(project);
  const hasMedia = Boolean(project.backgroundAsset || backgroundUrl || slides.length > 0);
  const videoAudioPanel = project.backgroundType === 'video' && project.backgroundAsset && !slides.length ? (() => {
    const separate = Boolean(project.backgroundAudioAsset && project.backgroundAudioAsset !== project.audioAsset);
    const usingMain = project.audioFromBackground === project.backgroundAsset && Boolean(project.audioAsset);
    return `<div class="inspector-section"><div class="eyebrow">ÂM THANH VIDEO</div><p class="muted small-text">${usingMain ? 'Đang dùng âm thanh của video này làm track Nhạc.' : separate ? 'Track âm thanh video đang tách riêng. Bật/tắt ở track Hình nền.' : 'Trích âm thanh của video để làm nhạc chính, căn lời và xuất MP4.'}</p><button class="button quiet full" data-action="video-audio" ${usingMain ? 'disabled' : ''}>${icon('music')} ${usingMain ? 'Đang dùng âm thanh video' : separate ? 'Dùng âm thanh video làm nhạc chính' : 'Lấy âm thanh từ video nền'}</button></div>`;
  })() : '';
  const rows = slides.map((slide, index) => `<div class="background-slide-row" data-slide-row="${index}"><span class="slide-number">${index + 1}</span><div class="slide-info"><strong title="${escape(slide.name || 'Ảnh nền')}">${escape(slide.name || 'Ảnh nền')}</strong><small>${time(slide.start)} – ${time(slide.end)} · ${slide.effectiveDuration.toFixed(1)} giây</small></div><label class="slide-duration"><input type="number" min="1" max="600" step="0.5" data-slide-duration="${index}" value="${slide.duration.toFixed(1)}" aria-label="Thời lượng ảnh ${index + 1}"><span>s</span></label><div class="slide-actions"><button type="button" class="icon-button" data-action="slide-up" data-slide-index="${index}" ${index === 0 ? 'disabled' : ''} aria-label="Đưa ảnh lên">↑</button><button type="button" class="icon-button" data-action="slide-down" data-slide-index="${index}" ${index === slides.length - 1 ? 'disabled' : ''} aria-label="Đưa ảnh xuống">↓</button><button type="button" class="icon-button danger-icon" data-action="slide-remove" data-slide-index="${index}" aria-label="Xoá ảnh">${icon('trash')}</button></div></div>`).join('');
  const slideshowPanel = `<div class="inspector-section"><div class="eyebrow">SLIDESHOW ẢNH</div><p class="muted small-text">Thêm 2–12 ảnh để làm video list nhạc. Ảnh cuối tự giữ đến hết bài nếu tổng thời lượng ngắn hơn.</p><button class="upload-area" data-action="background-slides">${icon('plus')} Thêm ảnh slideshow</button>${slides.length ? `<div class="background-slides-list">${rows}</div><div class="button-row"><button type="button" class="button quiet small" data-action="slides-equal">Chia đều</button><button type="button" class="button quiet small" data-action="slides-clear">Xoá slideshow</button></div><label class="control-label">Chuyển cảnh<select data-style="backgroundTransition"><option value="fade" ${project.style.backgroundTransition === 'fade' ? 'selected' : ''}>Mờ dần</option><option value="cut" ${project.style.backgroundTransition === 'cut' ? 'selected' : ''}>Cắt thẳng</option></select></label>${slider('Thời gian chuyển', 'backgroundTransitionDuration', .2, 2, 's', '.1')}` : '<p class="muted small-text">Chưa có slideshow. Chọn ảnh để bắt đầu; ảnh đơn hiện tại sẽ được đưa vào slide đầu.</p>'}</div>`;
  const editPanel = hasMedia ? `<div class="inspector-section"><div class="eyebrow">KHUNG HÌNH & MÀU</div><label class="control-label">Cách lấp khung<select data-style="backgroundFit"><option value="cover" ${project.style.backgroundFit === 'cover' ? 'selected' : ''}>Phủ kín (cover)</option><option value="contain" ${project.style.backgroundFit === 'contain' ? 'selected' : ''}>Vừa khung (contain)</option></select></label>${slider('Zoom', 'backgroundScale', 100, 160)}${slider('Dịch ngang', 'backgroundX', -50, 50)}${slider('Dịch dọc', 'backgroundY', -50, 50)}${slider('Độ sáng', 'backgroundBrightness', 50, 150)}${slider('Tương phản', 'backgroundContrast', 50, 150)}${slider('Bão hòa', 'backgroundSaturation', 0, 200)}${slider('Làm mờ', 'backgroundBlur', 0, 12, 'px')}<label class="control-label">Chuyển động ảnh<select data-style="backgroundAnimation">${backgroundAnimations.map(type => `<option value="${type}" ${project.style.backgroundAnimation === type ? 'selected' : ''}>${backgroundAnimationLabels[type]}</option>`).join('')}</select></label><p class="muted small-text">Chuyển động chỉ áp dụng cho ảnh. Video giữ nguyên thời gian phát, chỉ nhận khung/màu.</p><button type="button" class="button quiet full" data-action="reset-background-style">Đặt lại khung/màu</button></div>` : '<div class="inspector-section"><p class="muted small-text">Chọn ảnh hoặc video để mở chỉnh khung, màu và chuyển động.</p></div>';
  document.querySelector('#inspector-content').innerHTML = `<div class="inspector-section"><div class="eyebrow">NGUỒN HÌNH NỀN</div><button class="upload-area" data-action="background">${icon('plus')} Chọn một ảnh hoặc video</button><p class="muted small-text">${escape(slides.length ? `${slides.length} ảnh · slideshow đang bật` : project.backgroundName || 'Ảnh PNG/JPG/WebP hoặc video MP4/WebM · video nền tắt tiếng và lặp trong preview/xuất MP4.')}</p>${slider('Độ tối nền', 'backgroundDim', 0, 90)}<label class="control-label">Bảng màu<select id="theme-select">${lyricTemplates.map(({ key, name }) => `<option value="${key}" ${project.template === key ? 'selected' : ''}>${name}</option>`).join('')}</select></label><button class="button quiet full" data-action="reset-background">Dùng lại nền mẫu</button></div>${slideshowPanel}${editPanel}${videoAudioPanel}`;
}


function overlayRange(key, label, min, max, unit = '%') {
  const value = Math.round(project.overlay[key]);
  return `<label class="control-label">${label}<output id="overlay-out-${key}">${value}${unit}</output><input type="range" data-overlay-field="${key}" min="${min}" max="${max}" value="${value}"></label>`;
}

function renderOverlayInspector() {
  inspectorTab = 'overlay';
  document.querySelectorAll('[data-tab]').forEach(button => button.classList.toggle('active', button.dataset.tab === 'overlay'));
  const overlay = project.overlay;
  document.querySelector('#inspector-content').innerHTML = `<div class="inspector-section"><div class="eyebrow">THƯƠNG HIỆU</div><label class="switch-row">Tên bài & nghệ sĩ (góc trên trái)<input type="checkbox" data-project-field="showSongInfo" ${project.showSongInfo !== false ? 'checked' : ''}><span class="switch"></span></label><label class="switch-row">Watermark (góc dưới phải)<input type="checkbox" data-project-field="showWatermark" ${project.showWatermark !== false ? 'checked' : ''}><span class="switch"></span></label><label class="control-label">Chữ watermark<input data-project-field="watermarkText" maxlength="200" value="${escape(project.watermarkText || 'Minh Âm M.I')}"></label></div><div class="inspector-section"><div class="eyebrow">LỚP PHỦ</div><label class="control-label">Loại lớp phủ<select data-overlay-field="type">${[['none', 'Không dùng'], ['text', 'Văn bản'], ['image', 'Ảnh / logo']].map(([value, label]) => `<option value="${value}" ${overlay.type === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>${overlay.type === 'text' ? `<label class="control-label">Nội dung<textarea data-overlay-field="text" rows="2" maxlength="2000" placeholder="Nhập chữ cho lớp phủ">${escape(overlay.text)}</textarea></label><label class="control-label">Phông chữ<select data-overlay-field="fontFamily">${fonts.map(font => `<option value="${escape(font)}" ${overlay.fontFamily === font ? 'selected' : ''}>${escape(font)}</option>`).join('')}</select></label>${overlayRange('fontSize', 'Cỡ chữ', 10, 96, 'px')}<div class="color-row"><label>Màu chữ<input type="color" data-overlay-field="color" value="${escape(overlay.color)}"></label></div><div class="form-grid"><label class="control-label">Căn chữ<select data-overlay-field="textAlign">${[['left', 'Trái'], ['center', 'Giữa'], ['right', 'Phải']].map(([value, label]) => `<option value="${value}" ${overlay.textAlign === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label class="control-label">Độ đậm<select data-overlay-field="fontWeight">${[[400, 'Thường'], [500, 'Vừa'], [600, 'Bán đậm'], [700, 'Đậm'], [800, 'Rất đậm']].map(([value, label]) => `<option value="${value}" ${Number(overlay.fontWeight) === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label></div><label class="control-label">Giãn chữ<output id="overlay-out-letterSpacing">${overlay.letterSpacing}px</output><input type="range" data-overlay-field="letterSpacing" min="0" max="10" step="0.5" value="${overlay.letterSpacing}"></label><label class="control-label">Giãn dòng<output id="overlay-out-lineHeight">${overlay.lineHeight}</output><input type="range" data-overlay-field="lineHeight" min="1" max="2" step="0.05" value="${overlay.lineHeight}"></label><label class="control-label">Hiệu ứng<select data-overlay-field="animation">${overlayAnimations.map(type => `<option value="${type}" ${overlay.animation === type ? 'selected' : ''}>${overlayAnimationLabels[type]}</option>`).join('')}</select></label><p class="muted small-text">Hiệu ứng áp dụng cho preview và video xuất; chữ Đánh máy dùng mặt nạ, không đổi nội dung.</p>` : ''}${overlay.type === 'image' ? `<button type="button" class="upload-area" data-action="overlay-image">${icon('plus')} Chọn ảnh / logo</button><p class="muted small-text">${escape(overlay.name || 'Chưa chọn ảnh')}</p><label class="control-label">Hiệu ứng<select data-overlay-field="animation">${overlayAnimations.map(type => `<option value="${type}" ${overlay.animation === type ? 'selected' : ''}>${overlayAnimationLabels[type]}</option>`).join('')}</select></label>` : ''}${overlay.type !== 'none' ? `<div class="form-grid"><label class="control-label">Bắt đầu (giây)<input type="number" data-overlay-time="start" min="0" max="${project.duration}" step="0.1" value="${overlay.start.toFixed(1)}"></label><label class="control-label">Kết thúc (giây)<input type="number" data-overlay-time="end" min="0" max="${project.duration}" step="0.1" value="${overlay.end.toFixed(1)}"></label></div>${overlayRange('x', 'Vị trí ngang', 0, 100)}${overlayRange('y', 'Vị trí dọc', 0, 100)}${overlayRange('width', 'Chiều rộng', 5, 100)}${overlayRange('opacity', 'Độ hiện', 0, 100)}<button type="button" class="button quiet full" data-action="overlay-full">Áp dụng cả bài</button><p class="muted small-text">Kéo lớp phủ trên khung để đặt vị trí; kéo clip trên timeline để đổi thời gian.</p>` : '<p class="muted small-text">Chọn Văn bản hoặc Ảnh/logo để thêm lớp phủ.</p>'}</div>`;
}

function renderWaveInspector() {
  document.querySelectorAll('[data-tab]').forEach(button => button.classList.toggle('active', button.dataset.tab === 'wave'));
  const settings = project.visualizer;
  const range = (key, label, min, max, unit = '%') => `<label class="control-label">${label}<output id="wave-out-${key}">${Math.round(settings[key])}${unit}</output><input type="range" data-wave="${key}" min="${min}" max="${max}" value="${settings[key]}"></label>`;
  document.querySelector('#inspector-content').innerHTML = `<div class="inspector-section"><div class="eyebrow">LỚP SÓNG ÂM THANH</div><p class="muted small-text">Canvas phản ứng với âm thanh và giữ cùng kiểu khi xuất video. Chọn một trong 14 thiết kế.</p><label class="switch-row">Hiện lớp sóng<input type="checkbox" data-style="visualizer" ${project.style.visualizer ? 'checked' : ''}><span class="switch"></span></label><label class="control-label">Kiểu sóng<select data-wave="type">${['bars', 'mirror', 'line', 'ring', 'spectrum', 'multiRing', 'radial', 'particles', 'oscilloscope', 'blocks', 'dots', 'circularBars', 'ribbon', 'spiral'].map(type => `<option value="${type}" ${settings.type === type ? 'selected' : ''}>${waveName(type)}</option>`).join('')}</select></label><div class="color-row" style="display:${settings.colorMode === 'single' ? 'flex' : 'none'}"><label>Màu sóng<input type="color" data-wave="color" value="${settings.color}"></label></div><label class="control-label">Bảng màu<select data-wave="colorMode">${[['single', 'Đơn sắc'], ['rainbow', 'Cầu vồng'], ['sunset', 'Hoàng hôn'], ['ocean', 'Đại dương'], ['aurora', 'Cực quang']].map(([value, label]) => `<option value="${value}" ${settings.colorMode === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>${range('count', 'Số thanh / điểm', 8, 96, '')}${range('size', 'Chiều rộng lớp', 10, 100)}${range('height', ['ring', 'multiRing', 'radial', 'circularBars', 'spiral'].includes(settings.type) ? 'Đường kính lớp' : 'Chiều cao lớp', 3, 48)}${range('x', 'Vị trí ngang', 0, 100)}${range('y', 'Vị trí dọc', 0, 100)}${range('opacity', 'Độ hiện', 0, 100)}<label class="switch-row">Phát sáng<input type="checkbox" data-wave="glow" ${settings.glow ? 'checked' : ''}><span class="switch"></span></label></div><div class="inspector-section"><div class="eyebrow">THỜI GIAN HIỂN THỊ</div><label class="control-label">Bắt đầu (giây)<input type="number" data-wave="start" min="0" max="${project.duration}" step="0.1" value="${settings.start.toFixed(1)}"></label><label class="control-label">Kết thúc (giây)<input type="number" data-wave="end" min="0" max="${project.duration}" step="0.1" value="${settings.end.toFixed(1)}"></label><button class="button quiet full" data-action="wave-full">Áp dụng cả bài</button><p class="muted small-text">Kéo hai đầu clip Sóng trên timeline để cắt khoảng hiển thị; kéo giữa để di chuyển.</p></div>`;
}

function renderWaveform() {
  const track = document.querySelector('.audio-track'); if (!track) return;
  const bars = track.querySelectorAll('i');
  bars.forEach((bar, index) => { bar.style.height = `${engine.peaks ? Math.max(2, engine.peaks[index] * 65) : 3}px`; });
  track.querySelector('span').textContent = audioUrl ? `${project.audioName} · ${engine.peaks ? 'waveform âm thanh' : 'đang đọc waveform…'}` : backgroundAudioUrl ? `${project.backgroundName || 'Video nền'} · âm thanh video` : 'Chưa có âm thanh — bấm Thêm nhạc';
  timelineEditor?.drawWaveform();
}

function renderFontPicker() {
  const waveToggle = document.querySelector('#inspector-content [data-style="visualizer"]');
  if (waveToggle && inspectorTab === 'text') waveToggle.closest('label').firstChild.textContent = 'Sóng nhạc';
  const picker = document.querySelector('#inspector-content select[disabled]');
  if (!picker) return;
  picker.disabled = false; picker.dataset.style = 'fontFamily';
  picker.innerHTML = fonts.map(font => `<option ${font === project.style.fontFamily ? 'selected' : ''}>${font}</option>`).join('');
}

function renderLines() {
  const selected = project.lines.find(line => line.id === selectedLine);
  if (!selected?.words?.some(word => word.id === timelineView.wordId)) timelineView.wordId = null;
  renderLinesContent(); renderWordEditors();
  timelineEditor?.render();
  document.querySelector('[data-action="split-sentence"]').disabled = !selected || selected.text.trim().split(/\s+/u).length < 2;
  document.querySelector('[data-action="merge-sentence"]').disabled = !selected || project.lines.indexOf(selected) === project.lines.length - 1;
  document.querySelector('.lyrics-status').textContent = project.alignment ? `${project.alignment.engine} · ${project.alignment.reviewCount} từ cần kiểm tra` : 'Timing thủ công / minh họa · chưa qua AI';
}

function renderLinesContent() {
  document.querySelector('#line-count').textContent = project.lines.length;
  document.querySelector('#line-list').innerHTML = project.lines.length ? project.lines.map((line, index) => `<div class="line-card ${selectedLine === line.id ? 'selected' : ''}" data-line="${line.id}"><div class="line-top"><span>${String(index + 1).padStart(2, '0')}</span><button class="delete-line" data-delete="${line.id}" aria-label="Xóa câu ${index + 1}">×</button></div><textarea data-line-text="${line.id}" aria-label="Lời câu ${index + 1}" rows="2">${escape(line.text)}</textarea><div class="line-times"><input type="number" min="0" step="0.1" value="${line.start}" data-time="start" data-id="${line.id}" aria-label="Bắt đầu câu ${index + 1}"><span>→</span><input type="number" min="0" step="0.1" value="${line.end}" data-time="end" data-id="${line.id}" aria-label="Kết thúc câu ${index + 1}"><span>s</span></div></div>`).join('') : '<div class="empty-lyrics">Thêm câu lời đầu tiên<br>để bắt đầu câu chuyện.</div>';
  document.querySelector('#lyrics-track').innerHTML = project.lines.map(line => `<button class="lyric-clip ${selectedLine === line.id ? 'selected' : ''}" data-select="${line.id}" style="left:${Math.min(100, line.start / project.duration * 100)}%;width:${Math.max(.5, Math.min(project.duration - line.start, line.end - line.start) / project.duration * 100)}%" title="${escape(line.text)}">${escape(line.text)}</button>`).join('');
}

function renderWordEditors() {
  for (const card of document.querySelectorAll('.line-card')) {
    const line = project.lines.find(item => item.id === card.dataset.line);
    card.insertAdjacentHTML('beforeend', `<details class="word-details" ${selectedLine === line.id && line.words?.length ? 'open' : ''}><summary>${line.words?.length ? `${line.words.length} từ · sửa thời gian` : 'Thời gian từng từ'}</summary>${line.words?.length ? line.words.map((word, index) => `<div class="word-row ${word.review ? 'needs-review' : ''}"><button data-word-seek="${line.id}" data-word-index="${index}" title="Nghe từ này">${escape(word.text)}</button><input type="number" min="0" step="0.01" data-word-time="start" data-word-line="${line.id}" data-word-index="${index}" value="${word.start}" aria-label="Bắt đầu từ ${escape(word.text)}"><span>→</span><input type="number" min="0" step="0.01" data-word-time="end" data-word-line="${line.id}" data-word-index="${index}" value="${word.end}" aria-label="Kết thúc từ ${escape(word.text)}"></div>`).join('') : '<p class="muted small-text">Chạy Căn lời AI để tạo timing từng từ, hoặc chia tạm để chỉnh thủ công.</p>'}<button class="button quiet small full" data-split-words="${line.id}">Chia đều theo câu · thủ công</button></details>`);
    card.querySelectorAll('.word-row').forEach((row, index) => { row.classList.toggle('selected-word', line.words[index].id === timelineView.wordId); row.querySelector('button').setAttribute('aria-pressed', String(line.words[index].id === timelineView.wordId)); });
  }
  document.querySelectorAll('[data-time],[data-word-time]').forEach(input => { input.value = +Number(input.value).toFixed(4); });
}

function updateHistoryButtons() {
  const undo = document.querySelector('[data-action="undo"]'); const redo = document.querySelector('[data-action="redo"]');
  if (undo) undo.disabled = !editHistory.canUndo; if (redo) redo.disabled = !editHistory.canRedo;
}

function restoreHistory(direction) {
  timelineEditor?.cancelDrag(); stop(); auditionEnd = null;
  if (!editHistory.restore(project, direction)) return;
  if (!project.lines.some(line => line.id === selectedLine)) selectedLine = project.lines[0]?.id || null;
  currentTime = Math.min(currentTime, project.duration); if (audioUrl) audio.currentTime = currentTime;
  editor(); scheduleSave();
}

function seekTo(seconds) {
  currentTime = Math.max(0, Math.min(project.duration, seconds)); auditionEnd = null;
  if (timelineView.loop.enabled && (currentTime < timelineView.loop.start || currentTime >= timelineView.loop.end)) { timelineView.loop.enabled = false; timelineEditor?.renderLoop(); }
  if (audioUrl) audio.currentTime = currentTime;
  if (backgroundAudioUrl) backgroundAudio.currentTime = currentTime;
  syncBackgroundVideo(currentTime, playing); updatePlayback();
}

function audioClock() { return audioUrl ? audio : backgroundAudioUrl ? backgroundAudio : null; }
function syncBackgroundAudio(time = currentTime, shouldPlay = playing) {
  if (!backgroundAudioUrl) return;
  if (Math.abs(backgroundAudio.currentTime - time) > .08) backgroundAudio.currentTime = time;
  if (shouldPlay) { if (backgroundAudio.paused) backgroundAudio.play().catch(() => {}); }
  else if (!backgroundAudio.paused) backgroundAudio.pause();
}

function auditionWord(lineId, wordId) {
  const { line, word } = wordContext(project, lineId, wordId);
  stop(); selectedLine = line.id; timelineView.wordId = word.id;
  timelineView.loop.enabled = false;
  seekTo(Math.max(0, word.start - .1)); auditionEnd = Math.min(project.duration, word.end + .15);
  renderLines(); if (audioUrl || backgroundAudioUrl) togglePlay(true); else toast('Đã chọn từ. Thêm nhạc để nghe thử.');
}

function splitSentenceDialog() {
  const line = project.lines.find(item => item.id === selectedLine); if (!line) { toast('Chọn câu cần tách trước.'); return; }
  const words = line.text.trim().split(/\s+/u).filter(Boolean); if (words.length < 2) { toast('Câu cần có ít nhất hai từ để tách.'); return; }
  const selectedIndex = line.words?.findIndex(word => word.id === timelineView.wordId) ?? -1;
  const dialog = modal(`<header><div><div class="eyebrow">CHỈNH CẤU TRÚC LỜI</div><h2>Tách câu</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">Chọn từ sẽ bắt đầu câu mới. ${line.words?.length ? 'Timing từng từ được giữ nguyên.' : 'Câu chưa có timing từng từ; khoảng thời gian hiện tại sẽ được chia tạm theo số từ.'}</p><label class="control-label">Bắt đầu câu mới từ<select id="sentence-boundary">${words.slice(1).map((word, index) => `<option value="${index + 1}" ${index + 1 === (selectedIndex > 0 ? selectedIndex : Math.floor(words.length / 2)) ? 'selected' : ''}>${index + 2}. ${escape(words.slice(index + 1).join(' '))}</option>`).join('')}</select></label><footer><button class="button primary" id="confirm-split-sentence">Tách thành hai câu</button></footer>`);
  dialog.querySelector('#confirm-split-sentence').onclick = () => {
    try { const { second } = splitSentence(project, line.id, Number(dialog.querySelector('#sentence-boundary').value)); stop(); selectedLine = second.id; timelineView.wordId = second.words[0]?.id || null; dialog.close(); renderLines(); updatePlayback(); scheduleSave(); toast('Đã tách câu. Ctrl+Z để hoàn tác.'); }
    catch (error) { toast(error.message); }
  };
}

function mergeSelectedSentence() {
  try { const line = mergeSentence(project, selectedLine); stop(); selectedLine = line.id; renderLines(); updatePlayback(); scheduleSave(); toast('Đã gộp câu và giữ timing. Ctrl+Z để hoàn tác.'); }
  catch (error) { toast(error.message); }
}

function showShortcuts() {
  modal(`<header><div><div class="eyebrow">CHỈNH NHANH BẰNG BÀN PHÍM</div><h2>Phím tắt</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><dl class="shortcut-list">${[['Space', 'Phát / tạm dừng'], ['Ctrl / ⌘ + Z', 'Hoàn tác'], ['Ctrl / ⌘ + Shift + Z hoặc Ctrl + Y', 'Làm lại'], ['← / →', 'Tua 0,1 giây · Shift: 1 giây'], ['Alt + ← / →', 'Dịch từ đã chọn 0,02 giây · Shift: 0,1 giây'], ['+ / −', 'Phóng to / thu nhỏ timeline'], ['F', 'Phóng vừa câu đang chọn'], ['R', 'Bật / tắt lặp vùng đã chọn'], ['I / O', 'Đặt điểm vào / ra tại vị trí phát'], ['Escape', 'Dừng nghe và tắt lặp'], ['?', 'Mở bảng phím tắt']].map(([key, description]) => `<div><dt>${key}</dt><dd>${description}</dd></div>`).join('')}</dl><p class="muted small-text">Khi đang nhập chữ hoặc số, các phím giữ chức năng của ô nhập. Trên clip từ: kéo giữa để dịch cả từ, kéo hai đầu để chỉnh mốc; có thể dùng phím mũi tên khi clip đang được chọn bằng Tab.</p>`);
}

function persistMediaFile(kind, file, owner = project) {
  const revisions = mediaRevisions.get(owner) || {}; const revision = (revisions[kind] || 0) + 1;
  revisions[kind] = revision; mediaRevisions.set(owner, revisions);
  const pending = uploadMedia(file).then(asset => {
    if (mediaRevisions.get(owner)?.[kind] !== revision) return asset.id;
    owner[kind === 'audio' ? 'audioAsset' : 'backgroundAsset'] = asset.id;
    if (project === owner && page === 'editor') {
      if (kind === 'background') { applyStyle(); if (inspectorTab === 'scene') renderInspector('scene'); }
      scheduleSave();
    } else { try { saveProjects(projects); } catch {} }
    return asset.id;
  }).catch(error => { toast(`Chưa lưu được media: ${error.message}`); throw error; });
  activeUploads[kind] = pending; pending.catch(() => {}); return pending;
}

async function ensureMedia() {
  if (videoAudioTask) await videoAudioTask.catch(() => {});
  if (activeUploads.overlay) await activeUploads.overlay;
  if (activeUploads.audio) await activeUploads.audio;
  if (!project.audioAsset && !project.backgroundAudioAsset) {
    if (sourceIsDemo) {
      const blob = await fetch(getDemoAudio()).then(response => response.blob());
      await persistMediaFile('audio', new File([blob], 'Minh-Am-instrumental.wav', { type: 'audio/wav' }));
    } else if (currentAudioFile) await persistMediaFile('audio', currentAudioFile);
    else throw new Error('Hãy chọn file nhạc hoặc lấy âm thanh từ video nền trước khi xử lý.');
  }
  if (activeUploads.background) await activeUploads.background;
  if (!project.backgroundAsset && currentBackgroundFile) await persistMediaFile('background', currentBackgroundFile);
}

async function alignmentDialog() {
  try {
    if (sourceIsDemo) throw new Error('Bản mẫu dùng instrumental không có giọng hát. Hãy chọn bài hát của bạn trước khi căn lời AI.');
    const health = await api('/api/health');
    const capability = modelCapability(health, 'model');
    if (!capability.ready) throw new Error(capability.message);
    if (!project.lines.some(line => line.text.trim())) throw new Error('Hãy thêm lời bài hát trước khi căn.');
    const dialog = modal(`<header><div><div class="eyebrow">OMNI 300M · LOCAL CPU</div><h2>Căn thời gian từng từ</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">Lời phải đúng với bài hát và theo thứ tự xuất hiện. Kết quả sẽ thay timing hiện tại; các từ model khớp yếu được đánh dấu để bạn nghe lại.</p><label class="control-label">Vocal riêng để căn (không bắt buộc)<input id="alignment-vocal" type="file" accept="audio/*"></label><p class="muted small-text">Nếu có vocal đã tách, chọn file bắt đầu cùng thời điểm với nhạc gốc. Không chọn thì model dùng file nhạc đang nghe. Bản hiện tại chưa tự tách vocal.</p><div class="form-notice">${icon('clock')} Chạy bằng CPU; bài dài có thể cần vài phút. Không gửi âm thanh lên dịch vụ AI.</div><footer><button class="button quiet" id="backup-before-align">Lưu bản timing hiện tại</button><button class="button primary" id="run-align">Bắt đầu căn lời</button></footer>`);
    dialog.querySelector('.eyebrow').textContent = 'OMNI 300M · LOCAL AI';
    const vocalLabel = dialog.querySelector('#alignment-vocal').closest('label');
    vocalLabel.firstChild.textContent = 'File giọng hát đã tách beat (tùy chọn)';
    vocalLabel.insertAdjacentHTML('beforebegin', `<label class="control-label">Bộ xử lý<select id="alignment-provider"><option value="auto">Tự động · ưu tiên GPU</option>${health.providers?.includes('dml') ? '<option value="dml">GPU · DirectML</option>' : ''}<option value="cpu">CPU</option></select></label>`);
    const picker = dialog.querySelector('#alignment-provider');
    if ([...picker.options].some(option => option.value === health.defaultProvider)) picker.value = health.defaultProvider;
    if (!health.projectStorage) { try { const saved = localStorage.getItem('luma-compute-provider'); if ([...picker.options].some(option => option.value === saved)) picker.value = saved; } catch {} }
    dialog.querySelector('.muted.small-text').textContent = 'Có thể bỏ trống: app sẽ dùng bài hát đang nghe, gồm cả giọng và beat. Nếu chọn, đây phải là file ÂM THANH chỉ có giọng hát (vocal), không phải file lời TXT. Vocal cần cùng điểm bắt đầu và độ dài với nhạc gốc. App chưa tự tách vocal.';
    if (project.alignmentVocalAsset) {
      dialog.querySelector('.muted.small-text').textContent = 'Dự án đã có track vocal để căn lời. Có thể chọn file khác cho lượt căn này.';
    }
    const refreshComputeNote = () => {
      dialog.querySelector('.form-notice').textContent = picker.value === 'cpu' ? 'Chạy bằng CPU. Âm thanh được xử lý tại máy, không gửi lên dịch vụ AI.' : picker.value === 'dml' ? 'Dùng GPU DirectML cho phần model; một số phép toán và bước tìm timing vẫn dùng CPU. Nếu GPU lỗi, chọn CPU để thử lại.' : 'Ưu tiên GPU DirectML; nếu GPU không chạy được sẽ thử lại bằng CPU và ghi rõ kết quả. Lượt đầu có thể cần thời gian khởi tạo.';
    };
    picker.onchange = refreshComputeNote; refreshComputeNote();
    dialog.querySelector('#backup-before-align').onclick = saveFile;
    dialog.querySelector('#run-align').onclick = async event => {
      const button = event.currentTarget; button.disabled = true; button.textContent = 'Đang chuẩn bị media…';
      try {
        const capability = modelCapability(await readModelHealth(), 'model');
        if (!capability.ready) throw new Error(capability.message);
        await ensureMedia(); let vocalAsset = project.alignmentVocalAsset || undefined;
        const file = dialog.querySelector('#alignment-vocal').files[0]; if (file) vocalAsset = (await uploadMedia(file)).id;
        const owner = project; const provider = picker.value;
        try { localStorage.setItem('luma-compute-provider', provider); } catch {}
        api('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ computeProvider: provider }) }).catch(() => {});
        stop(); dialog.close();
        await performJob('align', { project: owner, vocalAsset, provider }, job => {
          if (project !== owner) return;
          owner.lines = job.result.lines.map(line => ({ ...line, id: makeId(), words: line.words.map(word => ({ ...word, id: makeId() })) }));
          owner.alignment = { engine: job.result.engine, reviewCount: job.result.reviewCount };
          selectedLine = owner.lines[0]?.id; currentTime = owner.lines[0]?.start || 0; audio.currentTime = currentTime;
          owner.mode = 'karaoke'; editor(); persist(); toast(`Đã căn từng từ. Có ${job.result.reviewCount} từ cần nghe kiểm tra.`);
          if (job.result.fallbackReason) toast('GPU chưa xử lý được tác vụ này; đã căn lại bằng CPU. Kết quả ghi rõ CPU.');
        });
      } catch (error) { toast(error.message); button.disabled = false; button.textContent = 'Bắt đầu căn lời'; }
    };
  } catch (error) { toast(error.message); }
}

function shortDialog() {
  const projectAvailable = Boolean(project) && page === 'editor';
  const state = { file: null, url: '', duration: 0, shorts: [], active: 0, mode: 'mp4' };
  const dialog = modal(`<div class="short-modal"><header><div><div class="eyebrow">SHORT CUTTER · LOCAL FFMPEG</div><h2>Cắt short từ video</h2></div><button type="button" class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><div class="short-source-tabs"><button type="button" data-short-source="mp4" class="active">Video MP4 đã xuất</button><button type="button" data-short-source="project" ${projectAvailable ? '' : 'disabled title="Mở một dự án để dùng chế độ này"'}>Từ dự án hiện tại</button></div><div class="short-source" id="short-source-mp4"><button type="button" class="upload-area" id="short-pick">${icon('plus')} Chọn video MP4 / WebM</button><input type="file" id="short-file" accept="video/mp4,video/webm" hidden><p class="muted small-text" id="short-file-name">Chọn file video đã xuất để cắt 1–2 short. Không cần render lại toàn bộ video.</p></div><p class="muted small-text short-project-note" id="short-project-note" hidden>Render lại từ dự án: giữ lời/overlay và bố cục theo tỉ lệ short. Cách này chậm hơn cắt MP4. Vùng crop tự động theo tỉ lệ; muốn kéo crop tự do, dùng Video MP4.</p><div class="short-editor" id="short-editor" hidden><div class="short-preview-wrap" id="short-preview-wrap"><div class="short-video-frame" id="short-video-frame"><video id="short-video" playsinline preload="metadata"></video><div class="short-crop" id="short-crop" aria-label="Khung crop short"><span>KÉO ĐỂ CHỌN KHUNG</span></div></div><div class="short-transport"><button type="button" class="button quiet small" id="short-play">${icon('play')} Phát</button><input type="range" id="short-seek" min="0" max="1" step="0.01" value="0" aria-label="Tua video"><span id="short-clock">0:00 / 0:00</span></div><p class="muted small-text">Khung trong là vùng sẽ xuất. Kéo khung để chọn nhân vật/chữ; audio của đoạn được giữ nguyên.</p></div><div class="short-list" id="short-list"></div><button type="button" class="button quiet small" id="short-add">${icon('plus')} Thêm short thứ 2</button><div class="short-actions"><button type="button" class="button primary" id="short-run">Xuất short</button><span class="muted small-text" id="short-status"></span></div><div class="short-result" id="short-result"></div></div></div>`);
  dialog.classList.add('short-dialog');
  const fileInput = dialog.querySelector('#short-file'); const editor = dialog.querySelector('#short-editor'); const sourceMp4 = dialog.querySelector('#short-source-mp4'); const projectNote = dialog.querySelector('#short-project-note'); const previewWrap = dialog.querySelector('#short-preview-wrap');
  const video = dialog.querySelector('#short-video'); const frame = dialog.querySelector('#short-video-frame');
  const crop = dialog.querySelector('#short-crop'); const list = dialog.querySelector('#short-list');
  const addButton = dialog.querySelector('#short-add'); const runButton = dialog.querySelector('#short-run');
  const status = dialog.querySelector('#short-status'); const result = dialog.querySelector('#short-result');
  const seek = dialog.querySelector('#short-seek'); const clock = dialog.querySelector('#short-clock'); const playButton = dialog.querySelector('#short-play');
  const current = () => state.shorts[state.active];
  const clampValue = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
  const durationLabel = seconds => `${time(seconds)} · ${seconds.toFixed(1)}s`;
  dialog.addEventListener('close', () => { if (state.url) URL.revokeObjectURL(state.url); video.pause(); });
  dialog.querySelector('#short-pick').onclick = () => fileInput.click();

  function defaultShort(start = 0) {
    const end = Math.min(state.duration || 20, start + 20);
    return { start: Math.max(0, Math.min(start, Math.max(0, (state.duration || 20) - .5))), end: Math.max(start + .5, end), aspect: '9:16', cropX: .5, cropY: 0 };
  }

  function setMode(mode) {
    if (mode === 'project' && !projectAvailable) { toast('Hãy mở một dự án để cắt short từ dự án.'); return; }
    state.mode = mode;
    dialog.querySelectorAll('[data-short-source]').forEach(button => button.classList.toggle('active', button.dataset.shortSource === mode));
    if (sourceMp4) sourceMp4.style.display = mode === 'mp4' ? '' : 'none';
    if (projectNote) projectNote.hidden = mode !== 'project';
    if (previewWrap) previewWrap.style.display = mode === 'mp4' ? '' : 'none';
    if (mode === 'project') {
      video.pause(); playButton.innerHTML = `${icon('play')} Phát`;
      state.duration = project.duration;
      state.shorts = state.shorts.map(short => { short.start = Math.min(short.start, Math.max(0, state.duration - .5)); short.end = Math.min(state.duration, Math.max(short.start + .5, short.end)); return short; });
      if (!state.shorts.length) state.shorts = [defaultShort(0)];
      editor.hidden = false; renderList();
      status.textContent = 'Render lại từ dự án; có thể chậm hơn cắt MP4.';
    } else {
      if (state.file && Number.isFinite(video.duration) && video.duration > 0) {
        state.duration = video.duration;
        state.shorts = state.shorts.map(short => { short.start = Math.min(short.start, Math.max(0, state.duration - .5)); short.end = Math.min(state.duration, Math.max(short.start + .5, short.end)); return short; });
      }
      editor.hidden = !state.file;
      status.textContent = '';
      if (state.file) renderList();
    }
  }

  dialog.querySelectorAll('[data-short-source]').forEach(button => { button.onclick = () => setMode(button.dataset.shortSource); });

  function updateClock() {
    const value = Number(video.currentTime) || 0;
    seek.value = String(Math.min(Number(video.duration) || 0, value));
    clock.textContent = `${time(value)} / ${time(Number(video.duration) || 0)}`;
  }

  function updateCrop() {
    const short = current();
    if (state.mode !== 'mp4' || !short || !video.videoWidth || !video.videoHeight) { crop.style.display = 'none'; return; }
    crop.style.display = 'block';
    const target = short.aspect === '1:1' ? 1 : short.aspect === '16:9' ? 16 / 9 : 9 / 16;
    const source = video.videoWidth / video.videoHeight;
    const width = source >= target ? target / source * 100 : 100;
    const height = source >= target ? 100 : source / target * 100;
    short.cropX = clampValue(short.cropX, 0, 1); short.cropY = clampValue(short.cropY, 0, 1);
    crop.style.width = `${width}%`; crop.style.height = `${height}%`;
    crop.style.left = `${short.cropX * (100 - width)}%`; crop.style.top = `${short.cropY * (100 - height)}%`;
    crop.classList.toggle('is-full', width > 99.5 && height > 99.5);
    crop.dataset.full = width > 99.5 && height > 99.5 ? 'true' : 'false';
  }

  function renderList() {
    state.active = clampValue(state.active, 0, Math.max(0, state.shorts.length - 1));
    list.innerHTML = state.shorts.map((short, index) => `<div class="short-card ${index === state.active ? 'active' : ''}" data-short-card="${index}"><div class="short-card-head"><strong>Short ${index + 1}</strong><span data-short-duration="${index}">${durationLabel(Math.max(0, short.end - short.start))}</span>${state.shorts.length > 1 ? `<button type="button" class="icon-button" data-short-remove="${index}" aria-label="Xoá short ${index + 1}">${icon('trash')}</button>` : ''}</div><div class="form-grid"><label class="control-label">Bắt đầu (giây)<input type="number" min="0" max="${state.duration}" step="0.1" data-short-start="${index}" value="${short.start.toFixed(1)}"></label><label class="control-label">Kết thúc (giây)<input type="number" min="0" max="${state.duration}" step="0.1" data-short-end="${index}" value="${short.end.toFixed(1)}"></label></div><div class="short-mark-row"><button type="button" class="button quiet small" data-short-mark="start" data-short-index="${index}">Lấy mốc đầu</button><button type="button" class="button quiet small" data-short-mark="end" data-short-index="${index}">Lấy mốc cuối</button></div><label class="control-label">Tỉ lệ<select data-short-aspect="${index}"><option value="9:16" ${short.aspect === '9:16' ? 'selected' : ''}>9:16 · dọc</option><option value="1:1" ${short.aspect === '1:1' ? 'selected' : ''}>1:1 · vuông</option><option value="16:9" ${short.aspect === '16:9' ? 'selected' : ''}>16:9 · ngang</option></select></label></div>`).join('');
    addButton.hidden = state.shorts.length >= 2;
    list.querySelectorAll('[data-short-card]').forEach(card => {
      card.onclick = event => { if (event.target.closest('button,input,select')) return; state.active = Number(card.dataset.shortCard); renderList(); };
    });
    list.querySelectorAll('[data-short-remove]').forEach(button => {
      button.onclick = () => { state.shorts.splice(Number(button.dataset.shortRemove), 1); state.active = Math.min(state.active, state.shorts.length - 1); renderList(); };
    });
    list.querySelectorAll('[data-short-start],[data-short-end]').forEach(input => {
      input.oninput = () => {
        const index = Number(input.dataset.shortStart ?? input.dataset.shortEnd); const short = state.shorts[index]; if (!short) return;
        if (input.dataset.shortStart !== undefined) short.start = Math.max(0, Math.min(state.duration, Number(input.value) || 0));
        else short.end = Math.max(0, Math.min(state.duration, Number(input.value) || 0));
        const label = list.querySelector(`[data-short-duration="${index}"]`); if (label) label.textContent = durationLabel(Math.max(0, short.end - short.start));
        updateCrop();
      };
    });
    list.querySelectorAll('[data-short-aspect]').forEach(select => {
      select.onchange = () => { const short = state.shorts[Number(select.dataset.shortAspect)]; if (short) short.aspect = select.value; updateCrop(); };
    });
    list.querySelectorAll('[data-short-mark]').forEach(button => {
      button.onclick = () => {
        const short = state.shorts[Number(button.dataset.shortIndex)]; if (!short) return;
        const at = state.mode === 'project' ? currentTime : video.currentTime;
        if (button.dataset.shortMark === 'start') short.start = Math.max(0, Math.min(state.duration - .5, at));
        else short.end = Math.max(.5, Math.min(state.duration, at));
        renderList();
      };
    });
    updateCrop();
  }

  let drag = null;
  crop.addEventListener('pointerdown', event => {
    if (crop.dataset.full === 'true' || !current()) return;
    event.preventDefault(); crop.setPointerCapture(event.pointerId);
    const rect = frame.getBoundingClientRect(); const short = current();
    drag = { x: event.clientX, y: event.clientY, cropX: short.cropX, cropY: short.cropY, rect };
  });
  crop.addEventListener('pointermove', event => {
    if (!drag || !current()) return;
    const short = current(); const width = crop.getBoundingClientRect().width; const height = crop.getBoundingClientRect().height;
    const availableX = Math.max(1, drag.rect.width - width); const availableY = Math.max(1, drag.rect.height - height);
    short.cropX = clampValue(drag.cropX + (event.clientX - drag.x) / availableX, 0, 1);
    short.cropY = clampValue(drag.cropY + (event.clientY - drag.y) / availableY, 0, 1);
    updateCrop();
  });
  const stopDrag = () => { drag = null; };
  crop.addEventListener('pointerup', stopDrag); crop.addEventListener('pointercancel', stopDrag);

  fileInput.onchange = event => {
    const file = event.target.files[0]; event.target.value = '';
    if (!file || !['video/mp4', 'video/webm'].includes(file.type)) { toast('Hãy chọn video MP4 hoặc WebM.'); return; }
    if (state.url) URL.revokeObjectURL(state.url);
    setMode('mp4'); state.file = file; state.url = URL.createObjectURL(file); state.duration = 0; state.shorts = []; state.active = 0;
    video.src = state.url; video.load(); editor.hidden = false;
    dialog.querySelector('#short-file-name').textContent = `${file.name} · đang đọc thông tin…`;
    result.innerHTML = ''; status.textContent = '';
  };
  video.onloadedmetadata = () => {
    if (!Number.isFinite(video.duration) || video.duration <= 0) { toast('Không đọc được thời lượng video.'); return; }
    state.duration = video.duration; seek.max = String(video.duration);
    if (!state.shorts.length) state.shorts = [defaultShort(0)];
    dialog.querySelector('#short-file-name').textContent = `${state.file.name} · ${time(state.duration)}`;
    renderList(); updateClock();
  };
  video.onerror = () => toast('Không đọc được video. Hãy thử MP4 H.264 hoặc WebM.');
  video.ontimeupdate = updateClock;
  video.onended = () => { playButton.innerHTML = `${icon('play')} Phát`; };
  seek.oninput = () => { video.currentTime = Number(seek.value); updateClock(); };
  playButton.onclick = async () => {
    if (video.paused) { await video.play().catch(() => {}); playButton.innerHTML = `${icon('pause')} Dừng`; }
    else { video.pause(); playButton.innerHTML = `${icon('play')} Phát`; }
  };
  addButton.onclick = () => {
    if (state.shorts.length >= 2) return;
    const last = state.shorts.at(-1); const start = last ? Math.min(Math.max(0, state.duration - .5), last.end) : 0;
    state.shorts.push(defaultShort(start)); state.active = state.shorts.length - 1; renderList(); updateCrop();
  };
  function validSegments() {
    const segments = state.shorts.map(short => ({ start: Number(short.start), end: Number(short.end), aspect: short.aspect, cropX: short.cropX, cropY: short.cropY }));
    for (const segment of segments) {
      if (!(segment.end > segment.start) || segment.start < 0 || segment.end > state.duration + .05 || segment.end - segment.start < .5 || segment.end - segment.start > 120) return null;
    }
    return segments;
  }

  async function exportProjectShorts() {
    const segments = validSegments();
    if (!segments) { toast('Mỗi short cần dài 0,5–120 giây và nằm trong video.'); return; }
    const owner = project; const old = runButton.textContent;
    runButton.disabled = true; runButton.textContent = 'Đang render short…'; status.textContent = 'Đang chuẩn bị media…'; result.innerHTML = '';
    try {
      await ensureMedia(); if (project !== owner) throw new Error('Dự án đang mở đã thay đổi.');
      const completed = [];
      for (const [index, segment] of segments.entries()) {
        stop();
        const shortProject = JSON.parse(JSON.stringify(owner)); shortProject.aspectRatio = segment.aspect;
        const job = await performJob('export', { project: shortProject, start: segment.start, end: segment.end, resolution: 1080, fps: 24, title: `Đang render short ${index + 1}/${segments.length}` });
        if (!job) { status.textContent = `Short ${index + 1} chưa xuất được.`; break; }
        completed.push({ job, segment, index });
      }
      result.innerHTML = completed.map(({ job, segment, index }) => `<div class="short-result-card"><strong>Short ${index + 1} · ${escape(segment.aspect)}</strong><small>${(segment.end - segment.start).toFixed(1)} giây · 1080p</small><video controls preload="metadata" src="/api/jobs/${job.id}/download?preview=1"></video><a class="button primary small" href="/api/jobs/${job.id}/download" download="Minh-Am-short-${index + 1}.mp4">Tải MP4</a></div>`).join('');
      status.textContent = completed.length ? 'Đã render xong short từ dự án.' : 'Chưa render được short.';
      if (completed.length) result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (error) { status.textContent = error.message; }
    finally { runButton.disabled = false; runButton.textContent = old; }
  }

  runButton.onclick = async () => {
    if (state.mode === 'project') { await exportProjectShorts(); return; }
    if (!state.file || !state.shorts.length) { toast('Hãy chọn video và ít nhất một short.'); return; }
    const segments = validSegments();
    if (!segments) { toast('Mỗi short cần dài 0,5–120 giây và nằm trong video.'); return; }
    if (!state.file || !state.shorts.length) { toast('Hãy chọn video và ít nhất một short.'); return; }
    video.pause(); playButton.innerHTML = `${icon('play')} Phát`;
    let uploaded = null; const old = runButton.textContent;
    runButton.disabled = true; runButton.textContent = 'Đang chuẩn bị…'; status.textContent = 'Đang tải video vào kho local…';
    try {
      uploaded = await uploadMedia(state.file, { temporary: true });
      const job = await performJob('short', { sourceId: uploaded.id, segments, title: 'Đang cắt short' });
      if (!job?.result?.files?.length) { status.textContent = 'Chưa cắt được short. Xem hộp thoại tác vụ để biết lỗi.'; return; }
      result.innerHTML = job.result.files.map(file => `<div class="short-result-card"><strong>${escape(file.filename)}</strong><small>${escape(file.format || 'MP4')} · ${(file.duration || 0).toFixed(1)} giây</small><video controls preload="metadata" src="/api/jobs/${job.id}/download?file=${encodeURIComponent(file.key)}&preview=1"></video><a class="button primary small" href="/api/jobs/${job.id}/download?file=${encodeURIComponent(file.key)}" download="${escape(file.filename)}">Tải MP4</a></div>`).join('');
      status.textContent = 'Đã cắt xong. Tải file hoặc mở video để kiểm tra.';
      result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (error) {
      if (uploaded) api(`/api/media/${uploaded.id}`, { method: 'DELETE' }).catch(() => {});
      status.textContent = error.message;
    } finally {
      runButton.disabled = false; runButton.textContent = old;
    }
  };
}


function videoExportDialog() {
  const dialog = modal(`<header><div><div class="eyebrow">LOCAL RENDER · H.264 + AAC</div><h2>Xuất video MP4</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><div class="form-grid"><label class="control-label">Chất lượng<select id="export-resolution"><option value="360">360p · thử nhanh</option><option value="720" selected>720p</option><option value="1080">1080p</option></select></label><label class="control-label">Tốc độ khung hình<select id="export-fps"><option value="24">24 fps</option><option value="30">30 fps</option></select></label><label class="control-label">Bắt đầu (giây)<input id="export-start" type="number" min="0" max="${project.duration}" step="0.1" value="0"></label><label class="control-label">Kết thúc (giây)<input id="export-end" type="number" min="0" max="${project.duration}" step="0.1" value="${project.duration.toFixed(3)}"></label></div><p class="muted small-text">Khung ${project.aspectRatio}. Video gồm nhạc, nền, kiểu chữ, tô lời từng từ nếu có timing, và lớp sóng. Renderer dùng CPU và dựng từng frame; 1080p chỉ là độ phân giải xuất, không phải AI upscale. Sóng xuất video có thể khác nhẹ do cách lấy mẫu phổ.</p><div class="form-notice">${icon('clock')} Nên xuất thử 5–10 giây ở 360p trước. Renderer dựng từng khung hình nên có thể chậm hơn thời gian thực.</div><footer><button class="button primary" id="run-video-export">Bắt đầu xuất MP4</button></footer>`);
  dialog.querySelector('#run-video-export').onclick = async event => {
    const button = event.currentTarget; button.disabled = true; button.textContent = 'Đang chuẩn bị media…';
    try {
      const start = Number(dialog.querySelector('#export-start').value); const end = Number(dialog.querySelector('#export-end').value);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > project.duration + .01) throw new Error('Khoảng xuất cần 0 ≤ bắt đầu < kết thúc ≤ thời lượng nhạc.');
      await ensureMedia();
      const payload = { project, start, end, resolution: Number(dialog.querySelector('#export-resolution').value), fps: Number(dialog.querySelector('#export-fps').value) };
      stop(); dialog.close();
      await performJob('export', payload, job => {
        const link = document.createElement('a'); link.href = `/api/jobs/${job.id}/download`; link.download = 'Minh-Am-Studio-video.mp4'; link.click(); toast('Đã xuất video MP4.');
      });
    } catch (error) { toast(error.message); button.disabled = false; button.textContent = 'Bắt đầu xuất MP4'; }
  };
}

function applyStyle() {
  const stage = document.querySelector('#stage');
  const lyric = document.querySelector('#preview-lyric');
  const style = project.style;
  lyric.style.fontFamily = fonts.includes(style.fontFamily) ? `"${style.fontFamily}", sans-serif` : 'sans-serif';
  renderFontPicker();
  stage.style.setProperty('--project-font', fonts.includes(style.fontFamily) ? `"${style.fontFamily}"` : '"Segoe UI"');
  stage.className = `stage ${project.template}`;
  stage.style.setProperty('--lyric-color', style.color);
  stage.style.setProperty('--accent', style.accent);
  lyric.style.fontSize = `clamp(14px, ${Math.max(20, Math.min(76, style.fontSize)) / 12}cqw, 76px)`;
  lyric.style.opacity = Math.max(0, Math.min(100, style.opacity)) / 100;
  lyric.style.textTransform = style.uppercase ? 'uppercase' : 'none';
  lyric.style.textShadow = style.glow ? `0 0 25px ${style.accent}, 0 2px 12px #000` : '0 2px 15px #0009';
  lyric.dataset.position = style.position;
  applyLyricLayout(lyric, style);
  const songInfo = document.querySelector('.stage-song'); if (songInfo) songInfo.hidden = project.showSongInfo === false;
  const watermark = document.querySelector('.stage-watermark'); if (watermark) { watermark.hidden = project.showWatermark === false; watermark.textContent = project.watermarkText || 'Minh Âm M.I'; }
  syncOverlay(stage, project, currentTime);
  const visualizer = document.querySelector('#visualizer');
  const settings = project.visualizer;
  const circularWave = ['ring', 'multiRing', 'radial', 'circularBars', 'spiral'].includes(settings.type);
  visualizer.style.display = style.visualizer ? 'block' : 'none';
  visualizer.style.width = circularWave ? `${settings.height}cqw` : `${settings.size}%`;
  visualizer.style.height = circularWave ? `${settings.height}cqw` : `${settings.height}%`;
  const canvas = visualizer.firstChild;
  const canvasSize = circularWave ? 700 : 1000; const canvasHeight = circularWave ? 700 : 320;
  if (canvas.width !== canvasSize || canvas.height !== canvasHeight) { canvas.width = canvasSize; canvas.height = canvasHeight; }
  visualizer.style.left = `${settings.x}%`; visualizer.style.top = `${settings.y}%`;
  updateWaveTrack(); updateOverlayTrack(); fitStage(); renderBackgroundTrack();
  document.querySelector('#background-shade').style.background = `rgba(0,0,0,${Math.max(0, Math.min(90, style.backgroundDim)) / 100})`;
  const landscape = document.querySelector('.landscape'); const video = document.querySelector('#background-video');
  const slideshow = (project.backgroundSlides || []).length > 0;
  if (backgroundUrl && project.backgroundType === 'video' && !slideshow) {
    landscape.style.backgroundImage = '';
    video.style.display = 'block';
    if (video.src !== new URL(backgroundUrl, location.href).href) { video.src = backgroundUrl; video.load(); }
    syncBackgroundVideo(currentTime, playing);
  } else {
    if (video) { video.pause(); video.removeAttribute('src'); video.load(); video.style.display = 'none'; }
    landscape.style.backgroundImage = '';
  }
  syncBackgroundFrame(stage, project, currentTime, { backgroundUrl });
}

function updatePlayback() {
  if (page !== 'editor') return;
  const precise = `${Math.floor(currentTime / 60)}:${(currentTime % 60).toFixed(1).padStart(4, '0')}`;
  document.querySelector('#transport-time').innerHTML = `${precise} <span>/ ${time(project.duration)}</span>`;
  document.querySelector('#playhead').style.left = `${currentTime / project.duration * 100}%`;
  syncBackgroundVideo(currentTime, playing);
  syncBackgroundFrame(document.querySelector('#stage'), project, currentTime, { backgroundUrl });
  updateBackgroundTrackTime();
  const line = project.lines.find(item => item.start <= currentTime && item.end > currentTime);
  updateLyric(document.querySelector('#preview-lyric'), project, currentTime);
  syncOverlay(document.querySelector('#stage'), project, currentTime);
  document.querySelector('#stage').classList.toggle('is-playing', playing);
  const canvas = document.querySelector('#visualizer canvas');
  drawVisualizer(canvas, project.visualizer, engine.frequencies(), currentTime, project.style.visualizer);
  timelineEditor?.updateTime(currentTime, playing);
  const playButton = document.querySelector('[data-action="play"]');
  if (playButton.dataset.playing !== String(playing)) { playButton.innerHTML = icon(playing ? 'pause' : 'play'); playButton.dataset.playing = String(playing); }
}

function download(name, content, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function syncBackgroundVideo(seconds = currentTime, shouldPlay = playing) {
  const video = document.querySelector('#background-video');
  if (!video || project?.backgroundType !== 'video' || !backgroundUrl || (project.backgroundSlides || []).length || !Number.isFinite(video.duration) || video.duration <= 0) return;
  const target = ((seconds % video.duration) + video.duration) % video.duration;
  if (Math.abs(video.currentTime - target) > .45) video.currentTime = target;
  if (shouldPlay) video.play().catch(() => {}); else video.pause();
}

function modal(content) {
  const element = document.createElement('dialog'); element.className = 'modal'; element.innerHTML = content;
  document.body.append(element); element.addEventListener('close', () => element.remove()); element.showModal();
  element.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => element.close()));
  element.addEventListener('click', event => { if (event.target === element) element.close(); });
  return element;
}

function newProject(mode = 'lyric') {
  const dialog = modal(`<form id="new-form"><header><div><div class="eyebrow">A NEW BEGINNING</div><h2>Bắt đầu câu chuyện mới</h2></div><button type="button" class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><div class="form-grid"><label class="control-label">Tên bài hát<input name="title" placeholder="Tên bản nhạc của bạn" required maxlength="200" autofocus></label><label class="control-label">Nghệ sĩ<input name="artist" placeholder="Tên nghệ sĩ" maxlength="200"></label></div><label class="control-label">Loại dự án<select name="mode"><option value="lyric" ${mode === 'lyric' ? 'selected' : ''}>Video Lyric</option><option value="karaoke" ${mode === 'karaoke' ? 'selected' : ''}>Karaoke</option></select></label><label class="control-label">Lời bài hát<textarea name="lyrics" rows="6" placeholder="Dán lời bài hát, mỗi câu trên một dòng…"></textarea></label><label class="lyric-upload">${icon('file')} Nhập lời từ file TXT<input type="file" id="lyrics-input" accept=".txt" hidden></label><div class="form-notice">${icon('clock')} Bản dựng giao diện: thời gian mỗi câu được chia tạm để thử thao tác, chưa chạy AI.</div><footer><button type="button" class="button quiet" id="cancel-new">Để sau</button><button class="button primary" type="submit">Tạo dự án ${icon('plus')}</button></footer></form>`);
  dialog.querySelector('#cancel-new').onclick = () => dialog.close();
  dialog.querySelector('.form-grid').insertAdjacentHTML('afterend', '<label class="control-label">File nhạc (có thể thêm sau)<input type="file" id="new-project-audio" accept="audio/*"></label>');
  dialog.querySelector('#lyrics-input').onchange = async event => { const file = event.target.files[0]; if (file) dialog.querySelector('[name="lyrics"]').value = await file.text(); };
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    const data = new FormData(event.target);
    const value = createProject(Object.fromEntries(data));
    value.title = value.title.trim() || 'Dự án chưa đặt tên';
    value.duration = Math.max(208, ...value.lines.map(line => line.end + 5));
    value.visualizer.start = 0; value.visualizer.end = value.duration;
    value.overlay = normalizeOverlay(value.overlay, value.duration); value.overlay.end = value.duration;
    const file = dialog.querySelector('#new-project-audio').files[0];
    dialog.close(); openProject(value); persist(); if (file) loadAudioFile(file); else toast('Dự án đã sẵn sàng. Bấm Thêm nhạc để chọn file.');
  };
}

function downloadSrt() {
  if (!project.lines.length) { toast('Chưa có câu lời để xuất phụ đề.'); return; }
  if (project.lines.some(line => line.end > project.duration)) { toast('Có câu lời vượt thời lượng nhạc. Hãy chỉnh lại thời gian trước khi xuất SRT.'); return; }
  const stamp = seconds => { const milliseconds = Math.round(seconds * 1000); return `${String(Math.floor(milliseconds / 3600000)).padStart(2, '0')}:${String(Math.floor(milliseconds / 60000) % 60).padStart(2, '0')}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0')},${String(milliseconds % 1000).padStart(3, '0')}`; };
  const lines = [...project.lines].sort((first, second) => first.start - second.start);
  download(`${project.title.replace(/[<>:"/\\|?*]/g, '_')}.srt`, lines.map((line, index) => `${index + 1}\n${stamp(line.start)} --> ${stamp(line.end)}\n${line.text}`).join('\n\n'), 'application/x-subrip;charset=utf-8');
  toast('Đã tải phụ đề SRT.');
}

function exportDialog() {
  const dialog = modal(`<header><div><div class="eyebrow">TAKE YOUR STORY WITH YOU</div><h2>Xuất & lưu dự án</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><button class="export-option" id="export-project">${icon('folder')}<div><strong>File dự án Minh Âm Studio</strong><small>Lưu lời, thời gian và thiết kế · JSON</small></div>${icon('download')}</button><button class="export-option" id="export-srt">${icon('file')}<div><strong>Phụ đề theo câu</strong><small>Thời gian do bạn chỉnh · SRT</small></div>${icon('download')}</button><div class="export-option disabled">${icon('play')}<div><strong>Video MP4</strong><small>Chưa tích hợp bộ render video / FFmpeg</small></div><span class="chip">SẮP TÍCH HỢP</span></div><p class="muted small-text">File dự án chưa đóng gói nhạc và ảnh. Giữ các file nguồn để chọn lại khi mở.</p>`);
  dialog.querySelector('#export-project').onclick = () => saveFile();
  dialog.querySelector('#export-project').insertAdjacentHTML('beforebegin', `<button class="export-option" id="export-bundle">${icon('folder')}<div><strong>Đóng gói dự án + media</strong><small>Gói .luma.zip để chuyển máy · không kèm model</small></div>${icon('download')}</button>`);
  dialog.querySelector('#export-bundle').onclick = event => exportProjectBundle(event.currentTarget);
  dialog.querySelector('#export-project strong').textContent = 'Bản JSON · không kèm media';
  dialog.querySelector('.export-option.disabled').outerHTML = `<button class="export-option" id="export-video">${icon('play')}<div><strong>Video MP4</strong><small>H.264 + AAC · renderer local · 16:9 / 9:16 / 1:1</small></div>${icon('download')}</button>`;
  dialog.querySelector('#export-video').onclick = () => { dialog.close(); videoExportDialog(); };
  dialog.querySelector('#export-video').insertAdjacentHTML('afterend', `<button class="export-option" id="export-short">${icon('play')}<div><strong>Cắt short từ video</strong><small>Chọn 1–2 đoạn · crop 9:16 / 1:1 · không render lại toàn bài</small></div>${icon('download')}</button>`);
  dialog.querySelector('#export-short').onclick = () => { dialog.close(); shortDialog(); };
  dialog.querySelector('p').textContent = 'Chọn gói .luma.zip để mang theo nhạc, ảnh/video nền, âm thanh video và logo lớp phủ. Bản JSON chỉ chứa nội dung dự án; cấu hình máy và model không nằm trong gói.';
  dialog.querySelector('#export-srt').onclick = downloadSrt;
}
async function saveFile() {
  try { if (audioUrl || backgroundAudioUrl || activeUploads.audio || activeUploads.background || activeUploads.overlay) await ensureMedia(); persist(); try { await diskLibrary.saveNow(project); } catch { toast('Chưa ghi được ổ đĩa; vẫn tải JSON của bản hiện tại để bạn giữ lại.'); } download(`${project.title.replace(/[<>:"/\\|?*]/g, '_')}.luma.json`, JSON.stringify(project, null, 2)); }
  catch (error) { toast(error.message); }
}

async function exportProjectBundle(button) {
  const original = button.innerHTML; const owner = project; button.disabled = true; button.textContent = 'Đang kiểm tra và đóng gói media…';
  try {
    if (audioUrl || backgroundAudioUrl || activeUploads.audio || activeUploads.background || activeUploads.overlay) await ensureMedia(); if (project !== owner) throw new Error('Dự án đang mở đã thay đổi. Hãy đóng gói lại dự án cần dùng.'); persist(); const record = await diskLibrary.saveNow(owner);
    if (!record) throw new Error('Chưa nhận được bản lưu trên ổ đĩa. Hãy thử lại.');
    await api(`/api/projects/${owner.id}/package-check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: record.revision }) });
    const link = document.createElement('a'); link.href = `/api/projects/${owner.id}/package?revision=${record.revision}`; link.download = `${owner.title}.luma.zip`; link.click();
    toast('Đã bắt đầu tải gói dự án cùng media. Theo dõi tiến độ trong mục tải xuống của trình duyệt.');
  } catch (error) { toast(error.message); }
  finally { if (button.isConnected) { button.disabled = false; button.innerHTML = original; } }
}

const savedDate = milliseconds => new Date(milliseconds).toLocaleString('vi-VN', { timeZone: 'Asia/Bangkok' });

async function backupDialog() {
  if (backupOpening) return;
  backupOpening = true; const owner = project; const trigger = document.querySelector('[data-action="backups"]'); if (trigger) trigger.disabled = true;
  try {
    stop(); if (audioUrl || backgroundAudioUrl || activeUploads.audio || activeUploads.background || activeUploads.overlay) await ensureMedia(); if (project !== owner || page !== 'editor') return; persist(); await diskLibrary.saveNow(owner);
    const value = await api(`/api/projects/${owner.id}/backups`); if (project !== owner || page !== 'editor') return;
    const dialog = modal(`<header><div><div class="eyebrow">LƯU TRÊN Ổ ĐĨA</div><h2>Bản lưu & khôi phục</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted small-text">Mỗi lần khôi phục tạo một bản hiện tại mới. Nội dung đang có được giữ vào bản dự phòng trước khi thay thế. Nhạc/ảnh vẫn được tham chiếu trong kho của máy này.</p><div class="backup-list">${value.backups.length ? value.backups.map(backup => `<div class="backup-row"><div><strong>${escape(savedDate(backup.savedAt))}</strong><small>${escape(backup.title)} · ${backup.lines} câu · ${backup.reason === 'restore' ? 'trước khôi phục' : backup.reason === 'manual' ? 'bản thủ công' : 'bản tự lưu'}</small></div><button class="button quiet small" data-restore-revision="${backup.revision}">Khôi phục</button></div>`).join('') : '<p class="muted">Chưa có bản cũ. Minh Âm Studio sẽ giữ bản dự phòng khi dự án được chỉnh sửa và lưu tiếp.</p>'}</div><footer><button class="button quiet" id="backup-machine-settings">Thiết lập máy</button><button class="button primary" id="create-backup">Giữ bản hiện tại</button></footer>`);
    dialog.querySelector('#backup-machine-settings').onclick = () => { dialog.close(); machineSettingsDialog(); };
    dialog.querySelector('#create-backup').onclick = async event => { const button = event.currentTarget; button.disabled = true; try { await diskLibrary.saveNow(owner); dialog.close(); if (project === owner && page === 'editor') backupDialog(); } catch (error) { toast(error.message); button.disabled = false; } };
    for (const button of dialog.querySelectorAll('[data-restore-revision]')) button.onclick = async () => {
      for (const action of dialog.querySelectorAll('button')) action.disabled = true;
      try {
        await diskLibrary.flush();
        const record = await api(`/api/projects/${owner.id}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: button.dataset.restoreRevision, expectedRevision: diskLibrary.revision(owner.id) }) });
        await diskLibrary.acknowledge(record); Object.assign(owner, validateProject(record.project)); dialog.close(); if (project === owner && page === 'editor') openProject(owner); saveProjects(projects); toast('Đã khôi phục bản dự án. Bản trước khi khôi phục vẫn được giữ trong lịch sử.');
      } catch (error) { toast(error.message); for (const action of dialog.querySelectorAll('button')) action.disabled = false; }
    };
  } catch (error) { toast(`Chưa mở được bản lưu: ${error.message}`); }
  finally { backupOpening = false; if (trigger?.isConnected) trigger.disabled = false; }
}

async function refreshStoragePanel(dialog) {
  const panel = dialog.querySelector('#storage-panel'); if (!panel) return;
  panel.innerHTML = `<div class="eyebrow">DUNG LƯỢNG & DỌN DẸP</div><p class="muted small-text">Đang tính dung lượng…</p>`;
  try {
    const storage = await api('/api/storage'); if (!panel.isConnected) return;
    const mediaUsed = Math.max(0, storage.media.usedBytes ?? storage.media.bytes - storage.media.orphanBytes);
    const mediaUsedCount = Math.max(0, storage.media.usedCount ?? storage.media.count - storage.media.orphanCount);
    const buckets = storage.jobs.video.buckets || {};
    const bucket = key => buckets[key] || { count: 0, bytes: 0 };
    panel.innerHTML = `<div class="eyebrow">DUNG LƯỢNG & DỌN DẸP</div>
      ${storageRow('Media đang dùng', `${mediaUsedCount} file · ${storageSize(mediaUsed)}`)}
      ${storageRow('Media không dùng', `${storage.media.orphanCount} file · ${storageSize(storage.media.orphanBytes)}`)}
      ${storageRow('Kết quả công cụ âm thanh', `${storage.jobs.audio.count} job · ${storageSize(storage.jobs.audio.bytes)}`)}
      ${storageRow('Video đã xuất (gồm short)', `${storage.jobs.video.count} lượt · ${storageSize(storage.jobs.video.bytes)}`)}
      ${storage.sources ? storageRow('Nguồn nhạc', `${storage.sources.count} bộ · ${storageSize(storage.sources.bytes)} · ${storage.sources.versionsBytes ? storageSize(storage.sources.versionsBytes) + ' version' : 'chưa có version'}`) : ''}
      ${storage.media.orphans?.length ? `<details class="storage-details"><summary>Xem ${storage.media.orphanCount} file media không dùng</summary><ul>${storage.media.orphans.slice(0, 8).map(item => `<li>${escape(item.name || item.id)} · ${storageSize(item.size)}</li>`).join('')}</ul>${storage.media.orphanCount > storage.media.orphans.length ? `<p class="muted small-text">…và ${storage.media.orphanCount - storage.media.orphans.length} file khác.</p>` : storage.media.orphans.length > 8 ? `<p class="muted small-text">…và ${storage.media.orphans.length - 8} file khác.</p>` : ''}</details>` : ''}
      ${storage.projectWarnings ? `<p class="muted small-text">Có ${storage.projectWarnings} dự án/bản dự phòng cần kiểm tra nên thao tác dọn media đang tạm khóa để tránh xóa nhầm.</p>` : ''}
      <div class="storage-actions"><button type="button" class="button quiet small" id="clean-media" ${!storage.media.orphanCount || storage.activeJob || storage.projectWarnings ? 'disabled' : ''}>Dọn media không dùng</button><button type="button" class="button quiet small" id="clean-audio-jobs" ${!storage.jobs.audio.count || storage.activeJob ? 'disabled' : ''}>Dọn kết quả âm thanh</button></div>
      <label class="control-label">Dọn video đã xuất<select id="storage-video-age">${[[7, 'Cũ hơn 7 ngày'], [1, 'Cũ hơn 1 ngày'], [30, 'Cũ hơn 30 ngày'], [0, 'Tất cả video']].map(([days, label]) => { const value = bucket(days === 0 ? 'all' : days); return `<option value="${days}">${label} · ${value.count} lượt · ${storageSize(value.bytes)}</option>`; }).join('')}</select></label>
      <button type="button" class="button quiet small full" id="clean-video-jobs">Dọn video theo mốc</button>
      <p class="muted small-text">Media mới hơn ${storage.media.graceMinutes} phút, media còn được dự án hoặc bản dự phòng dùng và tác vụ đang chạy luôn được giữ lại. Không thể hoàn tác thao tác dọn.</p>`;
    const confirmClean = (payload, title, detail) => {
      const box = modal(`<header><div><div class="eyebrow">DỌN DUNG LƯỢNG</div><h2>${title}</h2></div><button type="button" class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">${detail}</p><footer><button type="button" class="button quiet" data-close>Hủy</button><button type="button" class="button danger" id="confirm-storage-clean">Dọn ngay</button></footer>`);
      box.querySelector('#confirm-storage-clean').onclick = async event => {
        const button = event.currentTarget; button.disabled = true; button.textContent = 'Đang dọn…';
        try {
          if (payload.media) {
            if (page === 'editor' && project) persist();
            try { await diskLibrary.flush(); } catch { throw new Error('Chưa ghi được các dự án đang chờ lên ổ đĩa. Hãy thử lại sau khi lưu xong.'); }
          }
          const result = await api('/api/storage/clean', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
          box.close();
          const freed = (result.media?.bytes || 0) + (result.audioJobs?.bytes || 0) + (result.videoJobs?.bytes || 0) + (result.imports?.bytes || 0);
          toast(`Đã dọn ${freed ? storageSize(freed) : 'xong'}.`);
          refreshStoragePanel(dialog);
        } catch (error) { button.disabled = false; button.textContent = 'Thử lại'; toast(error.message); }
      };
    };
    panel.querySelector('#clean-media').onclick = () => {
      const names = storage.media.orphans.slice(0, 6).map(item => item.name || item.id).join(', ');
      confirmClean({ media: true }, 'Dọn media không dùng?', `Sẽ xóa ${storage.media.orphanCount} file media (${storageSize(storage.media.orphanBytes)}) không được dự án hay bản dự phòng nào dùng${names ? `, gồm: ${escape(names)}${storage.media.orphanCount > 6 ? '…' : ''}` : ''}. File mới hơn ${storage.media.graceMinutes} phút và media còn trong bản lưu hiện tại/dự phòng được giữ lại.`);
    };
    panel.querySelector('#clean-audio-jobs').onclick = () => confirmClean({ audioJobs: true }, 'Dọn kết quả công cụ âm thanh?', `Sẽ xóa ${storage.jobs.audio.count} thư mục kết quả (${storageSize(storage.jobs.audio.bytes)}). File WAV bạn đã tải về máy không bị ảnh hưởng.`);
    const videoButton = panel.querySelector('#clean-video-jobs');
    const updateVideoButton = () => {
      const days = Number(panel.querySelector('#storage-video-age').value); const value = bucket(days === 0 ? 'all' : days);
      videoButton.disabled = !value.count; videoButton.textContent = `Dọn ${value.count} lượt video · ${storageSize(value.bytes)}`;
    };
    panel.querySelector('#storage-video-age').onchange = updateVideoButton; updateVideoButton();
    videoButton.onclick = () => {
      const days = Number(panel.querySelector('#storage-video-age').value); const value = bucket(days === 0 ? 'all' : days);
      confirmClean({ videoOlderThanDays: days }, 'Dọn video đã xuất?', `Sẽ xóa ${value.count} video (${storageSize(value.bytes)}) ${days === 0 ? 'đã xuất' : `cũ hơn ${days} ngày`}. Hãy tải các video bạn cần giữ trước khi dọn.`);
    };
  } catch (error) { if (panel.isConnected) panel.innerHTML = `<div class="eyebrow">DUNG LƯỢNG & DỌN DẸP</div><p class="muted small-text">Chưa đọc được dung lượng: ${escape(error.message)}</p>`; }
}

async function machineSettingsDialog() {
  try {
    const [settings, health] = await Promise.all([api('/api/settings'), api('/api/health')]);
    const dialog = modal(`<header><div><div class="eyebrow">CẤU HÌNH RIÊNG MÁY NÀY</div><h2>Thiết lập lưu trữ</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><label class="control-label">Bộ xử lý AI mặc định<select id="machine-compute" ${health.providers.length ? '' : 'disabled'}>${[['auto', 'Tự động · ưu tiên GPU'], ['dml', 'GPU · DirectML'], ['cpu', 'CPU']].filter(([provider]) => health.providers.includes(provider)).map(([provider, name]) => `<option value="${provider}" ${settings.computeProvider === provider ? 'selected' : ''}>${name}</option>`).join('')}</select><small>${escape(modelCapability(health, 'model').message)}</small></label><label class="control-label">Số bản dự phòng cho mỗi dự án<select id="machine-backups">${[5, 10, 20, 50].map(count => `<option value="${count}" ${settings.backupLimit === count ? 'selected' : ''}>${count} bản</option>`).join('')}</select></label><div class="storage-panel" id="storage-panel"><div class="eyebrow">DUNG LƯỢNG & DỌN DẸP</div><p class="muted small-text">Đang tính dung lượng…</p></div><div class="form-notice">${icon('folder')} Nội dung dự án nằm trong data/projects, media trong data/media, nguồn nhạc trong data/sources. Cấu hình này nằm riêng trong machine/settings.json, không được đưa vào gói chuyển máy.</div><p class="muted small-text">Bản hiện tại ghi ổ đĩa sau mỗi đợt chỉnh sửa; bản cũ được giữ khoảng 15 giây/lần và khi lưu thủ công hoặc khôi phục. Chưa bật đồng bộ OneDrive tự động.</p><footer><button class="button primary" id="save-machine-settings">Lưu cấu hình máy</button></footer>`);
    refreshStoragePanel(dialog);
    dialog.querySelector('#save-machine-settings').onclick = async event => {
      const button = event.currentTarget; button.disabled = true;
      try { const value = await api('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ computeProvider: dialog.querySelector('#machine-compute').value || settings.computeProvider, backupLimit: Number(dialog.querySelector('#machine-backups').value) }) }); try { localStorage.setItem('luma-compute-provider', value.computeProvider); } catch {} dialog.close(); toast('Đã lưu cấu hình riêng cho máy này.'); }
      catch (error) { button.disabled = false; toast(error.message); }
    };
  } catch (error) { toast(error.message); }
}

app.addEventListener('click', event => {
  const button = event.target.closest('button, a');
  if (!button) return;
  const action = button.dataset.action;
  if (button.tagName === 'A') event.preventDefault();
  if (action === 'home' || button.dataset.page) {
    if (project && page === 'editor') { clearTimeout(persistTimeout); persist(); }
    timelineEditor?.destroy(); timelineEditor = null; auditionEnd = null;
    stop();
    const target = button.dataset.page || 'home';
    page = target;
    if (target === 'home') home();
    else if (target === 'sources') renderSourcesPage(sourceContext());
    else if (target === 'source') openSourceSet(currentSourceId, sourceContext());
    else if (target === 'albums') renderAlbums({ ...sourceContext(), isActive: () => page === 'albums' });
    else catalog();
  }
  if (button.dataset.tool) audioToolDialog(button.dataset.tool);
  if (button.dataset.deleteProject) confirmProjectDelete(button.dataset.deleteProject);
  if (action === 'new') newProject(button.dataset.mode);
  if (action === 'demo' || button.dataset.template) { const value = demoProject(); if (button.dataset.template) value.template = button.dataset.template; openProject(value); persist(); }
  if (button.dataset.open) { openProject(projects.find(item => item.id === button.dataset.open)); if ((project.audioName && !sourceIsDemo && !project.audioAsset) || (project.backgroundName && !project.backgroundAsset)) toast('Chọn lại nhạc/ảnh để lưu nguồn vào kho local mới của Minh Âm Studio'); }
  if (action === 'import') document.querySelector('#project-file').click();
  if (action === 'save') saveFile();
  if (action === 'shorts') shortDialog();
  if (action === 'export') exportDialog();
  if (action === 'audio') document.querySelector('#audio-file').click();
  if (action === 'audio-source') sourcePickerDialog({ modal, toast, attachToProject: asset => attachAudioAsset(asset) });
  if (action === 'align') alignmentDialog();
  if (action === 'backups') backupDialog();
  if (action === 'machine-settings') machineSettingsDialog();
  if (action === 'undo') restoreHistory('undo');
  if (action === 'redo') restoreHistory('redo');
  if (action === 'split-sentence') splitSentenceDialog();
  if (action === 'merge-sentence') mergeSelectedSentence();
  if (action === 'export-srt') downloadSrt();
  if (action === 'background') document.querySelector('#background-file').click();
  if (action === 'background-slides') document.querySelector('#background-slides-file').click();
  if (action === 'slide-up' || action === 'slide-down' || action === 'slide-remove') {
    const index = Number(button.dataset.slideIndex); const slides = [...(project.backgroundSlides || [])];
    if (Number.isInteger(index) && slides[index]) {
      if (action === 'slide-remove') slides.splice(index, 1);
      else { const target = action === 'slide-up' ? index - 1 : index + 1; if (target >= 0 && target < slides.length) [slides[index], slides[target]] = [slides[target], slides[index]]; }
      project.backgroundSlides = normalizeBackgroundSlides(slides, project.duration);
      applyStyle(); updatePlayback(); renderInspector('scene'); scheduleSave();
    }
  }
  if (action === 'slides-equal') {
    const slides = project.backgroundSlides || []; const each = +(project.duration / Math.max(1, slides.length)).toFixed(2);
    slides.forEach(slide => { slide.duration = each; }); project.backgroundSlides = normalizeBackgroundSlides(slides, project.duration);
    applyStyle(); updatePlayback(); renderInspector('scene'); scheduleSave();
  }
  if (action === 'slides-clear') {
    project.backgroundSlides = []; applyStyle(); updatePlayback(); renderInspector('scene'); scheduleSave();
  }
  if (action === 'reset-background-style') {
    Object.assign(project.style, { backgroundFit: 'cover', backgroundScale: 100, backgroundX: 0, backgroundY: 0, backgroundBrightness: 100, backgroundContrast: 100, backgroundSaturation: 100, backgroundBlur: 0, backgroundAnimation: 'none', backgroundTransition: 'fade', backgroundTransitionDuration: .6 });
    applyStyle(); updatePlayback(); renderInspector('scene'); scheduleSave();
  }
  if (button.dataset.backgroundStart !== undefined) seekTo(Number(button.dataset.backgroundStart));
  if (action === 'overlay-image') document.querySelector('#overlay-file').click();
  if (action === 'overlay-full') { project.overlay.start = 0; project.overlay.end = project.duration; applyStyle(); updatePlayback(); updateOverlayTrack(); if (inspectorTab === 'overlay') renderOverlayInspector(); scheduleSave(); }
  if (action === 'video-audio') videoAudioAction();
  if (button.dataset.muteTrack) {
    if (button.dataset.muteTrack === 'audio' && project.audioAsset) project.audioMuted = !project.audioMuted;
    if (button.dataset.muteTrack === 'background' && project.backgroundAudioAsset) project.backgroundMuted = !project.backgroundMuted;
    updateTrackMutes(); updatePlayback(); scheduleSave();
  }
  if (action === 'reset-background') { if (backgroundUrl.startsWith('blob:')) URL.revokeObjectURL(backgroundUrl); backgroundUrl = ''; currentBackgroundFile = null; project.backgroundName = ''; project.backgroundAsset = ''; project.backgroundType = 'image'; project.backgroundSlides = []; project.audioFromBackground = ''; Object.assign(project.style, { backgroundFit: 'cover', backgroundScale: 100, backgroundX: 0, backgroundY: 0, backgroundBrightness: 100, backgroundContrast: 100, backgroundSaturation: 100, backgroundBlur: 0, backgroundAnimation: 'none', backgroundTransition: 'fade', backgroundTransitionDuration: .6 }); clearBackgroundAudioTrack(); const revisions = mediaRevisions.get(project) || {}; revisions.background = (revisions.background || 0) + 1; mediaRevisions.set(project, revisions); activeUploads.background = null; applyStyle(); renderInspector('scene'); scheduleSave(); }
  if (button.dataset.tab) renderInspector(button.dataset.tab);
  if (action === 'restart') { timelineView.loop.enabled = false; timelineEditor?.renderLoop(); seekTo(0); }
  if (action === 'play') togglePlay();
  if (action === 'wave-full') { project.visualizer.start = 0; project.visualizer.end = project.duration; renderInspector('wave'); applyStyle(); updatePlayback(); scheduleSave(); }
  if (action === 'reset-lyric-position') { project.style.lyricOffsetX = 0; project.style.lyricOffsetY = 0; applyStyle(); renderInspector('text'); updatePlayback(); scheduleSave(); }
  if (action === 'add-line') {
    const hasAudio = Boolean(audioUrl || backgroundAudioUrl);
    const desired = Math.max(currentTime, ...project.lines.map(line => line.end), 0);
    const start = hasAudio ? Math.min(desired, Math.max(0, project.duration - 1)) : desired;
    const line = { id: makeId(), text: 'Câu lời mới', start: +start.toFixed(3), end: +(hasAudio ? Math.min(project.duration, start + 5) : start + 5).toFixed(3), words: [] };
    if (!hasAudio) project.duration = Math.max(project.duration, line.end + 1);
    project.lines.push(line); selectedLine = line.id; editor(); scheduleSave();
  }
  if (button.dataset.delete) { const index = project.lines.findIndex(line => line.id === button.dataset.delete); project.lines = project.lines.filter(line => line.id !== button.dataset.delete); if (selectedLine === button.dataset.delete) selectedLine = project.lines[Math.min(index, project.lines.length - 1)]?.id || null; refreshReviewCount(project); renderLines(); updatePlayback(); scheduleSave(); }
  if (button.dataset.splitWords) {
    const line = project.lines.find(item => item.id === button.dataset.splitWords); const words = line.text.trim().split(/\s+/u).filter(Boolean);
    line.words = words.map((text, index) => ({ id: makeId(), text, start: +(line.start + (line.end - line.start) * index / words.length).toFixed(3), end: +(line.start + (line.end - line.start) * (index + 1) / words.length).toFixed(3), review: true, source: 'manual' }));
    project.mode = 'karaoke'; selectedLine = line.id; refreshReviewCount(project); renderLines(); updatePlayback(); scheduleSave();
  }
  if (button.dataset.wordSeek) {
    const line = project.lines.find(item => item.id === button.dataset.wordSeek); auditionWord(line.id, line.words[Number(button.dataset.wordIndex)].id);
  }
  if (button.dataset.select) { selectedLine = button.dataset.select; timelineView.wordId = null; const line = project.lines.find(item => item.id === selectedLine); seekTo(line.start); renderLines(); updatePlayback(); document.querySelector('.line-card.selected')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
});

app.addEventListener('input', event => {
  const element = event.target;
  if (element.id === 'search') document.querySelector('#project-grid').innerHTML = projectCards(element.value);
  if (!project || page !== 'editor') return;
  if (element.dataset.projectField) {
    const key = element.dataset.projectField;
    if (key === 'showSongInfo' || key === 'showWatermark') project[key] = element.checked;
    else if (key === 'watermarkText') project.watermarkText = element.value;
    applyStyle(); updatePlayback(); scheduleSave(); return;
  }
  if (element.dataset.overlayField) {
    const key = element.dataset.overlayField;
    if (key === 'type') {
      project.overlay.type = element.value;
      if (element.value !== 'none' && !(project.overlay.end > project.overlay.start)) { project.overlay.start = 0; project.overlay.end = project.duration; }
      if (project.overlay.end > project.duration) project.overlay.end = project.duration;
      applyStyle(); updatePlayback(); updateOverlayTrack(); scheduleSave(); renderOverlayInspector(); return;
    }
    if (['text', 'color', 'fontFamily', 'textAlign', 'animation'].includes(key)) project.overlay[key] = element.value;
    else project.overlay[key] = Number(element.value);
    const output = document.querySelector(`#overlay-out-${key}`);
    if (output) output.textContent = `${element.value}${key === 'fontSize' || key === 'letterSpacing' ? 'px' : key === 'lineHeight' ? '' : '%'}`;
    applyStyle(); updatePlayback(); updateOverlayTrack(); scheduleSave(); return;
  }
  if (element.id === 'aspect-ratio') { project.aspectRatio = element.value; applyStyle(); updatePlayback(); scheduleSave(); }
  if (element.dataset.wave && !['start', 'end'].includes(element.dataset.wave)) {
    const key = element.dataset.wave;
    project.visualizer[key] = element.type === 'checkbox' ? element.checked : element.type === 'range' ? Number(element.value) : element.value;
    if (key === 'type' && ['ring', 'multiRing', 'radial', 'circularBars', 'spiral'].includes(element.value) && project.visualizer.y > 72) project.visualizer.y = 52;
    const output = document.querySelector(`#wave-out-${key}`); if (output) output.textContent = `${element.value}${key === 'count' ? '' : '%'}`;
    applyStyle(); updatePlayback(); scheduleSave();
    if (key === 'type' || key === 'colorMode') renderInspector('wave');
  }
  if (element.dataset.style) {
    const key = element.dataset.style;
    project.style[key] = element.type === 'checkbox' ? element.checked : element.type === 'range' ? Number(element.value) : element.value;
    const output = document.querySelector(`#out-${key}`); if (output) output.textContent = element.value + (key === 'fontSize' || key === 'backgroundBlur' ? 'px' : key === 'backgroundTransitionDuration' ? 's' : '%');
    applyStyle(); updatePlayback(); scheduleSave();
  }
  if (element.id === 'project-title') { project.title = element.value; document.querySelector('#stage-title').textContent = element.value; scheduleSave(); }
  if (element.id === 'artist') { project.artist = element.value; document.querySelector('.stage-song small').textContent = element.value; scheduleSave(); }
  if (element.id === 'volume') { volume = Number(element.value); engine.setVolume(volume); }
  if (element.dataset.trackVolume) {
    const key = `${element.dataset.trackVolume}Volume`;
    project[key] = normalizeTrackVolume(element.valueAsNumber);
    updateTrackMutes();
    scheduleSave(key);
  }
  if (element.id === 'mode') { project.mode = element.value; updatePlayback(); scheduleSave(); }
  if (element.id === 'theme-select') { project.template = element.value; applyStyle(); scheduleSave(); }
  if (element.dataset.lineText) {
    const line = project.lines.find(line => line.id === element.dataset.lineText); const hadWords = Boolean(line.words?.length);
    line.text = element.value; line.words = []; project.alignment = null; timelineView.wordId = null;
    if (hadWords) element.closest('.line-card').querySelector('.word-details').innerHTML = `<summary>Timing từ cần cập nhật</summary><p class="muted small-text">Lời đã thay đổi. Có thể hoàn tác để lấy lại timing hoặc căn/chia lại từ.</p><button class="button quiet small full" data-split-words="${line.id}">Chia đều theo câu · thủ công</button>`;
    const clip = document.querySelector(`[data-select="${line.id}"]`); if (clip) { clip.textContent = line.text; clip.title = line.text; }
    timelineEditor?.render(); updatePlayback(); scheduleSave();
  }
});

app.addEventListener('focusin', event => {
  const element = event.target; const lineId = element.dataset.lineText || element.dataset.wordLine || element.dataset.id;
  if (!lineId || page !== 'editor') return;
  const line = project.lines.find(item => item.id === lineId); if (!line) return;
  selectedLine = line.id;
  if (element.dataset.wordIndex !== undefined) timelineView.wordId = line.words?.[Number(element.dataset.wordIndex)]?.id || null;
  else timelineView.wordId = null;
  document.querySelectorAll('.line-card').forEach(card => card.classList.toggle('selected', card.dataset.line === lineId));
  timelineEditor?.render();
  document.querySelector('[data-action="split-sentence"]').disabled = line.text.trim().split(/\s+/u).length < 2;
  document.querySelector('[data-action="merge-sentence"]').disabled = project.lines.indexOf(line) === project.lines.length - 1;
});

app.addEventListener('change', event => {
  const element = event.target;
  if (element.dataset.slideDuration !== undefined) {
    const index = Number(element.dataset.slideDuration); const value = Number(element.value); const slide = project.backgroundSlides?.[index];
    if (!slide || element.value === '' || !Number.isFinite(value) || value < 1) { if (slide) element.value = slide.duration.toFixed(1); toast('Thời lượng mỗi ảnh cần từ 1 giây trở lên.'); return; }
    slide.duration = Math.min(600, value); project.backgroundSlides = normalizeBackgroundSlides(project.backgroundSlides, project.duration);
    applyStyle(); updatePlayback(); renderInspector('scene'); scheduleSave(); return;
  }
  if (element.dataset.overlayTime) {
    const key = element.dataset.overlayTime; const overlay = project.overlay; const value = Number(element.value);
    const valid = element.value !== '' && Number.isFinite(value) && value >= 0 && value <= project.duration && (key === 'start' ? value < overlay.end : value > overlay.start);
    if (!valid) { element.value = overlay[key].toFixed(1); toast('Thời gian lớp phủ cần 0 ≤ bắt đầu < kết thúc ≤ thời lượng bài.'); return; }
    changeOverlayTime(key, value); if (inspectorTab === 'overlay') renderOverlayInspector();
    return;
  }
  if (element.dataset.wordTime) {
    const line = project.lines.find(item => item.id === element.dataset.wordLine); const index = Number(element.dataset.wordIndex); const word = line.words[index];
    const key = element.dataset.wordTime;
    try { if (element.value === '') throw new Error('Hãy nhập mốc thời gian hợp lệ.'); adjustWord(project, line.id, word.id, { [key]: Number(element.value) }); }
    catch (error) { element.value = word[key]; toast(error.message); return; }
    selectedLine = line.id; timelineView.wordId = word.id;
    renderLines(); updatePlayback(); scheduleSave();
  }
  if (['start', 'end'].includes(element.dataset.wave)) {
    const value = Number(element.value); const key = element.dataset.wave; const settings = project.visualizer;
    if (element.value === '' || !Number.isFinite(value) || value < 0 || value > project.duration || (key === 'start' ? value >= settings.end : value <= settings.start)) {
      element.value = settings[key].toFixed(1); toast('Khoảng sóng cần 0 ≤ bắt đầu < kết thúc ≤ thời lượng nhạc.'); return;
    }
    changeWaveTiming(key, value); scheduleSave();
  }
  if (element.dataset.time) {
    const line = project.lines.find(item => item.id === element.dataset.id);
    const value = Number(element.value);
    const valid = element.value !== '' && Number.isFinite(value) && value >= 0 && (element.dataset.time === 'start' ? value < line.end : value > line.start) && value <= project.duration;
    if (!valid) { element.value = line[element.dataset.time]; toast('Cần 0 ≤ bắt đầu < kết thúc ≤ thời lượng bài.'); return; }
    const oldStart = line.start; const oldEnd = line.end;
    line[element.dataset.time] = value;
    for (const word of line.words || []) {
      word.start = +(line.start + (word.start - oldStart) / (oldEnd - oldStart) * (line.end - line.start)).toFixed(3);
      word.end = +(line.start + (word.end - oldStart) / (oldEnd - oldStart) * (line.end - line.start)).toFixed(3); word.source = 'manual';
    }
    renderLines(); updatePlayback(); scheduleSave();
  }
  if (element.dataset.lineText) renderLines();
});

app.addEventListener('click', event => {
  const seek = event.target.closest('#seek-area');
  if (!seek) return;
  const bounds = seek.getBoundingClientRect(); seekTo((event.clientX - bounds.left) / bounds.width * project.duration);
});

document.querySelector('#project-file').onchange = async event => {
  const file = event.target.files[0]; if (!file) return;
  try {
    if (/\.json$/i.test(file.name)) {
      if (file.size > 10000000) throw new Error('File JSON quá lớn (tối đa 10 MB).');
      const value = validateProject(JSON.parse(await file.text())); value.id = makeId(); value.updatedAt = Date.now(); openProject(value); persist(); toast('Đã nhập JSON thành dự án riêng. Media cần có trong kho này hoặc được chọn lại.');
    } else {
      toast('Đang nhập và kiểm tra gói dự án…');
      const record = await api('/api/projects/import', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
      await diskLibrary.acknowledge(record); const value = validateProject(record.project); projects.unshift(value); openProject(value); saveProjects(projects); toast('Đã nhập đủ dự án và media. Bản cũ vẫn được giữ nguyên.');
    }
  }
  catch (error) { toast(error.message); }
  event.target.value = '';
};
async function extractVideoAudioAsset() {
  if (!project.backgroundAsset || project.backgroundType !== 'video') throw new Error('Hãy chọn video nền trước khi lấy âm thanh.');
  if (videoAudioTask) throw new Error('Đang lấy âm thanh từ video. Hãy chờ hoàn tất.');
  const owner = project; const videoId = project.backgroundAsset;
  const task = api(`/api/media/${videoId}/extract-audio`, { method: 'POST' });
  videoAudioTask = task;
  try {
    const asset = await task;
    if (project !== owner || project.backgroundAsset !== videoId) throw new Error('Dự án hoặc video nền đã thay đổi. Hãy thử lại.');
    return asset;
  } finally { if (videoAudioTask === task) videoAudioTask = null; }
}

async function ensureVideoAudioAsset() {
  if (!project.backgroundAsset || project.backgroundType !== 'video') throw new Error('Hãy chọn video nền trước khi lấy âm thanh.');
  if (project.backgroundAudioAsset) return { id: project.backgroundAudioAsset, name: `${project.backgroundName || 'Video nền'} (âm thanh)`, url: `/api/media/${project.backgroundAudioAsset}` };
  if (project.audioFromBackground === project.backgroundAsset && project.audioAsset) return { id: project.audioAsset, name: project.audioName, url: `/api/media/${project.audioAsset}` };
  return extractVideoAudioAsset();
}

function clearBackgroundAudioTrack() {
  backgroundAudio.pause(); backgroundAudio.removeAttribute('src'); backgroundAudio.load(); backgroundAudioUrl = '';
  project.backgroundAudioAsset = ''; project.backgroundMuted = true;
  updateTrackMutes();
}

function attachAudioAsset(asset, fromBackground = '') {
  stop(); if (audioUrl && !sourceIsDemo) URL.revokeObjectURL(audioUrl);
  sourceIsDemo = false; engine.reset(); currentAudioFile = null;
  audioUrl = asset.url || `/api/media/${asset.id}`;
  project.audioSource = ''; project.audioAsset = asset.id; project.alignmentVocalAsset = ''; project.audioName = asset.name || 'Âm thanh video nền';
  project.audioMuted = false; project.audioFromBackground = fromBackground;
  project.alignment = null; project.lines.forEach(line => { line.words = []; });
  const source = audioUrl;
  audio.onloadedmetadata = () => {
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
    const wasFull = project.visualizer.start === 0 && Math.abs(project.visualizer.end - project.duration) < .1;
    const wasFullOverlay = project.overlay.start === 0 && Math.abs(project.overlay.end - project.duration) < .1;
    project.duration = audio.duration; project.visualizer = normalizeVisualizer(project.visualizer, project.duration);
    if (wasFull) project.visualizer.end = project.duration;
    project.overlay = normalizeOverlay(project.overlay, project.duration); if (wasFullOverlay) project.overlay.end = project.duration;
    currentTime = 0; audio.currentTime = 0;
    editor(); persist(); updateTrackMutes();
    toast(fromBackground ? 'Đã dùng âm thanh của video nền làm track Nhạc.' : 'Đã kết nối track âm thanh.');
    showAudioOverflowWarning(project.duration);
  };
  audio.onerror = () => toast('Không đọc được track âm thanh này.');
  audio.src = audioUrl;
  fetch(audioUrl).then(response => { if (!response.ok) throw new Error('missing'); return response.blob(); }).then(blob => { if (audioUrl === source) return engine.waveform(blob); }).then(() => { if (page === 'editor' && audioUrl === source) renderWaveform(); }).catch(() => {});
  editHistory.reset(project); historyProjectId = project.id; updateHistoryButtons();
  auditionEnd = null; timelineView.wordId = null; timelineView.loop = { enabled: false, start: 0, end: project.duration };
  updateTrackMutes();
}

function attachBackgroundAudioAsset(asset) {
  if (asset.id === project.audioAsset) { toast('Âm thanh này đang là track Nhạc; không thêm trùng.'); return; }
  project.backgroundAudioAsset = asset.id; project.backgroundMuted = false;
  backgroundAudioUrl = asset.url || `/api/media/${asset.id}`;
  backgroundAudio.src = backgroundAudioUrl; backgroundAudio.currentTime = currentTime; backgroundAudio.load();
  if (playing) backgroundAudio.play().catch(() => {});
  editHistory.reset(project); historyProjectId = project.id; updateHistoryButtons();
  updateTrackMutes(); updatePlayback(); scheduleSave();
  toast('Đã thêm âm thanh video vào mix. Bật/tắt ở track Hình nền.');
}

async function runVideoAudio(action) {
  const owner = project;
  try {
    toast('Đang lấy âm thanh từ video nền…');
    const asset = await ensureVideoAudioAsset();
    if (project !== owner) return;
    if (action === 'mix') {
      if (!project.audioAsset) throw new Error('Chưa có track Nhạc để mix. Hãy chọn "Dùng làm nhạc chính".');
      if (asset.id === project.audioAsset) throw new Error('Âm thanh video đang là track Nhạc; không thêm trùng.');
      attachBackgroundAudioAsset(asset);
    } else {
      clearBackgroundAudioTrack();
      attachAudioAsset(asset, project.backgroundAsset);
    }
  } catch (error) { toast(error.message); }
  if (project === owner) { renderInspector('scene'); updateTrackMutes(); }
}

async function autoExtractVideoAudio(videoId) {
  if (!project || project.backgroundAsset !== videoId || project.backgroundType !== 'video' || project.audioAsset || sourceIsDemo) return;
  const owner = project;
  try {
    const asset = await extractVideoAudioAsset();
    if (project !== owner || project.backgroundAsset !== videoId || project.audioAsset || sourceIsDemo) return;
    attachAudioAsset(asset, videoId);
  } catch (error) { if (project === owner) toast(error.message); }
}

function videoAudioAction() {
  if (!project.backgroundAsset || project.backgroundType !== 'video') { toast('Hãy chọn video nền trước.'); return; }
  if (project.audioFromBackground === project.backgroundAsset && project.audioAsset) { toast('Video này đang được dùng làm track Nhạc.'); return; }
  if (project.backgroundAudioAsset || !project.audioAsset) { runVideoAudio('main'); return; }
  const dialog = modal(`<header><div><div class="eyebrow">ÂM THANH VIDEO NỀN</div><h2>Dùng âm thanh từ video</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">Video nền có thể có âm thanh. Bạn muốn dùng nó thay nhạc hiện tại hay thêm vào mix cùng nhạc hiện tại?</p><footer><button class="button quiet" data-close>Hủy</button><button class="button quiet" id="video-audio-mix">Thêm vào mix</button><button class="button primary" id="video-audio-main">Dùng làm nhạc chính</button></footer>`);
  dialog.querySelector('#video-audio-main').onclick = () => { dialog.close(); runVideoAudio('main'); };
  dialog.querySelector('#video-audio-mix').onclick = () => { dialog.close(); runVideoAudio('mix'); };
}

function showAudioOverflowWarning(duration) {  if (!project || document.querySelector('dialog[data-audio-overflow]')) return;
  const overflow = project.lines.filter(line => line.end > duration + .02);
  if (!overflow.length) return;
  const latest = Math.max(...overflow.map(line => line.end));
  const dialog = modal(`<header><div><div class="eyebrow">KIỂM TRA THỜI LƯỢNG</div><h2>Nhạc mới ngắn hơn timing lời</h2></div><button class="icon-button" data-close aria-label="Đóng">${icon('close')}</button></header><p class="muted">File nhạc mới dài ${time(duration)}, nhưng ${overflow.length} câu đang kết thúc sau mốc này (muộn nhất ${time(latest)}). Xuất MP4 và SRT sẽ bị chặn cho tới khi timing nằm trong bài.</p><p class="muted small-text">Co toàn bộ lời sẽ giữ thứ tự và khoảng cách tương đối giữa các câu, nén toàn bộ lời vào ${time(duration)}. Bạn có thể Undo sau đó.</p><footer><button class="button quiet" data-close>Giữ nguyên, tôi sẽ chỉnh tay</button><button class="button primary" id="fit-lyrics-to-audio">Co toàn bộ lời theo bài</button></footer>`);
  dialog.dataset.audioOverflow = '1';
  dialog.querySelector('#fit-lyrics-to-audio').onclick = () => {
    const maxEnd = Math.max(...project.lines.map(line => line.end), .1); const factor = duration / maxEnd;
    const scale = value => +Math.min(duration, value * factor).toFixed(3);
    for (const line of project.lines) {
      line.start = scale(line.start); line.end = scale(line.end);
      for (const word of line.words || []) { word.start = scale(word.start); word.end = scale(word.end); word.source = 'manual'; word.review = false; }
    }
    if (project.lines.some(line => line.words?.length)) project.alignment = null;
    refreshReviewCount(project); dialog.close(); currentTime = Math.min(currentTime, duration);
    editor(); scheduleSave(); toast('Đã co lời theo thời lượng bài mới. Ctrl+Z để hoàn tác.');
  };
}

function loadAudioFile(file) {
  if (!file || !project) return;
  const owner = project;
  stop(); if (audioUrl && !sourceIsDemo) URL.revokeObjectURL(audioUrl); sourceIsDemo = false; engine.reset();
  currentAudioFile = file; audioUrl = URL.createObjectURL(file); project.audioSource = ''; project.audioAsset = ''; project.alignmentVocalAsset = ''; project.audioMuted = false; project.audioFromBackground = '';
  audio.onloadedmetadata = () => { if (Number.isFinite(audio.duration) && audio.duration > 0) { const sameSource = project.audioName === file.name && Math.abs(project.duration - audio.duration) < .1; if (!sameSource) { project.alignment = null; project.lines.forEach(line => { line.words = []; }); } const wasFull = project.visualizer.start === 0 && Math.abs(project.visualizer.end - project.duration) < .1; const wasFullOverlay = project.overlay.start === 0 && Math.abs(project.overlay.end - project.duration) < .1; project.duration = audio.duration; project.visualizer = normalizeVisualizer(project.visualizer, project.duration); project.backgroundSlides = normalizeBackgroundSlides(project.backgroundSlides, project.duration); if (wasFull) project.visualizer.end = project.duration; project.overlay = normalizeOverlay(project.overlay, project.duration); if (wasFullOverlay) project.overlay.end = project.duration; currentTime = 0; project.audioName = file.name; editor(); persist(); updateTrackMutes(); toast('Đã kết nối âm thanh. Kiểm tra timing theo bài nhạc mới.'); showAudioOverflowWarning(project.duration); } };
  audio.onerror = () => { URL.revokeObjectURL(audioUrl); audioUrl = ''; audio.removeAttribute('src'); toast('Trình duyệt không đọc được file nhạc này. Hãy thử MP3 hoặc WAV.'); };
  const metadataHandler = audio.onloadedmetadata;
  audio.onloadedmetadata = () => {
    metadataHandler();
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
    editHistory.reset(project); historyProjectId = project.id; updateHistoryButtons();
    auditionEnd = null; timelineView.wordId = null; timelineView.loop = { enabled: false, start: 0, end: project.duration };
    timelineEditor?.setZoom(0); timelineEditor?.renderLoop();
  };
  audio.src = audioUrl;
  engine.waveform(file).then(() => { if (page === 'editor') renderWaveform(); }).catch(() => toast('Không đọc được waveform, bạn vẫn có thể thử phát file.'));
  persistMediaFile('audio', file).then(() => { if (project === owner) updateTrackMutes(); }).catch(() => {});
}
document.querySelector('#audio-file').onchange = event => {
  loadAudioFile(event.target.files[0]);
  event.target.value = '';
};
document.querySelector('#background-file').onchange = event => {
  const file = event.target.files[0]; if (!file || !project) return;
  const extensionType = /\.mp4$/i.test(file.name) ? 'video/mp4' : /\.webm$/i.test(file.name) ? 'video/webm' : '';
  const normalizedType = file.type || extensionType;
  const isImage = normalizedType.startsWith('image/'); const isVideo = ['video/mp4', 'video/webm'].includes(normalizedType);
  if (!isImage && !isVideo) { toast('Hãy chọn ảnh hoặc video nền MP4/WebM.'); event.target.value = ''; return; }
  const sourceFile = file.type ? file : new File([file], file.name, { type: normalizedType });
  currentBackgroundFile = sourceFile; clearBackgroundAudioTrack(); project.backgroundSlides = []; project.backgroundAsset = ''; project.backgroundType = isVideo ? 'video' : 'image';
  if (backgroundUrl.startsWith('blob:')) URL.revokeObjectURL(backgroundUrl); backgroundUrl = URL.createObjectURL(sourceFile); project.backgroundName = file.name; applyStyle(); renderInspector('scene'); scheduleSave();
  const pending = persistMediaFile('background', sourceFile);
  if (isVideo) pending.then(assetId => {
    if (!assetId || project.backgroundAsset !== assetId || page !== 'editor') return;
    renderInspector('scene'); updateTrackMutes();
    if (project.audioAsset || sourceIsDemo) return;
    toast('Đang lấy âm thanh từ video nền…');
    autoExtractVideoAudio(assetId);
  }).catch(() => {});
  event.target.value = '';
};
document.querySelector('#background-slides-file').onchange = async event => {
  const files = [...event.target.files]; event.target.value = '';
  if (!project || !files.length) return;
  if (project.backgroundType === 'video' && project.backgroundAsset) { toast('Hãy bỏ video nền trước khi tạo slideshow ảnh để tránh mất phần âm thanh video.'); return; }
  const accepted = file => ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.type) || /\.(png|jpe?g|webp|svg)$/i.test(file.name);
  const valid = files.filter(accepted).map(file => file.type ? file : new File([file], file.name, { type: file.name.split('.').pop() === 'svg' ? 'image/svg+xml' : `image/${file.name.split('.').pop().toLowerCase() === 'jpg' ? 'jpeg' : file.name.split('.').pop().toLowerCase()}` }));
  if (valid.length < files.length) toast('Chỉ nhận ảnh tĩnh PNG/JPG/WebP/SVG cho slideshow.');
  if (!valid.length) return;
  const existing = project.backgroundSlides || [];
  const slots = Math.max(0, 12 - existing.length);
  if (!slots) { toast('Slideshow tối đa 12 ảnh.'); return; }
  const adding = valid.slice(0, slots); if (adding.length < valid.length) toast('Chỉ thêm tối đa 12 ảnh vào slideshow.');
  const owner = project;
  try {
    if (activeUploads.background) await activeUploads.background.catch(() => {});
    const assets = [];
    for (const file of adding) assets.push(await uploadMedia(file));
    if (project !== owner) return;
    const slides = [...(project.backgroundSlides || [])];
    if (!slides.length && project.backgroundAsset && project.backgroundType !== 'video') {
      slides.push({ id: makeId(), asset: project.backgroundAsset, name: project.backgroundName || 'Ảnh hiện tại', type: 'image', duration: Math.max(1, project.duration / (assets.length + 1)) });
      if (backgroundUrl.startsWith('blob:')) URL.revokeObjectURL(backgroundUrl);
      backgroundUrl = ''; currentBackgroundFile = null; project.backgroundAsset = ''; project.backgroundName = ''; project.backgroundType = 'image';
    }
    const used = slides.reduce((sum, slide) => sum + slide.duration, 0);
    const each = Math.max(1, (Math.max(adding.length, project.duration - used)) / adding.length);
    for (const asset of assets) slides.push({ id: makeId(), asset: asset.id, name: asset.name, type: 'image', duration: each });
    project.backgroundSlides = normalizeBackgroundSlides(slides, project.duration);
    applyStyle(); updatePlayback(); renderInspector('scene'); scheduleSave();
    toast(`Đã thêm ${assets.length} ảnh vào slideshow.`);
  } catch (error) { toast(`Chưa thêm được ảnh slideshow: ${error.message}`); }
};

document.querySelector('#overlay-file').onchange = async event => {
  const file = event.target.files[0]; event.target.value = '';
  if (!file || !project) return;
  if (!file.type.startsWith('image/')) { toast('Hãy chọn ảnh PNG/JPG/WebP/GIF/SVG cho lớp phủ.'); return; }
  const owner = project;
  const pending = uploadMedia(file); activeUploads.overlay = pending;
  try {
    const asset = await pending;
    if (project !== owner) return;
    owner.overlay.asset = asset.id; owner.overlay.name = asset.name; owner.overlay.type = 'image';
    if (!(owner.overlay.end > owner.overlay.start)) { owner.overlay.start = 0; owner.overlay.end = owner.duration; }
    applyStyle(); updatePlayback(); updateOverlayTrack(); if (inspectorTab === 'overlay') renderOverlayInspector(); scheduleSave();
    toast('Đã thêm ảnh/logo làm lớp phủ.');
  } catch (error) { toast(`Chưa tải được ảnh lớp phủ: ${error.message}`); }
  finally { if (activeUploads.overlay === pending) activeUploads.overlay = null; }
};
function togglePlay(bounded = false) {
  if (!bounded) auditionEnd = null;
  if (currentTime >= project.duration) { currentTime = 0; if (audioUrl) audio.currentTime = 0; if (backgroundAudioUrl) backgroundAudio.currentTime = 0; }
  if (playing) stop();
  else {
    if (!audioUrl && !backgroundAudioUrl) { toast('Chưa có âm thanh. Bấm Thêm nhạc, chọn video nền có tiếng hoặc mở một bản mẫu có instrumental.'); return; }
    if (timelineView.loop.enabled && (currentTime < timelineView.loop.start || currentTime >= timelineView.loop.end)) seekTo(timelineView.loop.start);
    playing = true; lastFrame = performance.now(); syncBackgroundVideo(currentTime, true);
    if (audioUrl) audio.currentTime = currentTime;
    if (backgroundAudioUrl) backgroundAudio.currentTime = currentTime;
    engine.resume().then(() => {
      if (!playing) return;
      const plays = [];
      if (audioUrl) plays.push(audio.play());
      if (backgroundAudioUrl) plays.push(backgroundAudio.play());
      return Promise.allSettled(plays).then(results => { if (!results.some(result => result.status === 'fulfilled')) throw new Error('no audio'); });
    }).catch(() => { stop(); toast('Không phát được âm thanh. Hãy chọn lại file.'); editor(); });
  }
  document.querySelector('[data-action="play"]').innerHTML = icon(playing ? 'pause' : 'play');
  updatePlayback();
}
document.addEventListener('keydown', event => {
  if (page !== 'editor' || document.querySelector('dialog[open]') || event.defaultPrevented || event.isComposing) return;
  const editing = document.activeElement.closest('input,textarea,select,[contenteditable="true"]'); if (editing) return;
  const command = event.ctrlKey || event.metaKey; const key = event.key.toLowerCase();
  if (command && (key === 'z' || key === 'y')) { event.preventDefault(); restoreHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo'); return; }
  if (command) return;
  if (event.code === 'Space' && document.activeElement.tagName !== 'BUTTON') { event.preventDefault(); togglePlay(); }
  else if (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault();
    try { const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? .1 : .02); if (adjustWord(project, selectedLine, timelineView.wordId, { delta }, true)) { stop(); renderLines(); updatePlayback(); scheduleSave(`word-key:${timelineView.wordId}`); } }
    catch (error) { toast(error.message); }
  } else if (['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); seekTo(currentTime + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : .1)); }
  else if (event.key === '+' || event.key === '=') { event.preventDefault(); timelineEditor?.setZoom(timelineView.zoom + .5); }
  else if (event.key === '-') { event.preventDefault(); timelineEditor?.setZoom(timelineView.zoom - .5); }
  else if (key === 'f') { event.preventDefault(); timelineEditor?.fitSelection(); }
  else if (key === 'r') { event.preventDefault(); timelineEditor?.toggleLoop(); }
  else if (key === 'i' || key === 'o') { event.preventDefault(); timelineEditor?.setLoopBoundary(key === 'i' ? 'start' : 'end', currentTime); }
  else if (event.key === 'Escape') { timelineEditor?.cancelDrag(); stop(); auditionEnd = null; timelineView.loop.enabled = false; timelineEditor?.renderLoop(); updatePlayback(); }
  else if (event.key === '?') { event.preventDefault(); showShortcuts(); }
});
window.addEventListener('beforeunload', () => { if (project && page === 'editor') { clearTimeout(persistTimeout); try { saveDraft(project, diskLibrary.state(project.id)); } catch {} persist(); } });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && project && page === 'editor') { clearTimeout(persistTimeout); persist(); diskLibrary.flush().catch(() => {}); } });
function frame(now) {
  if (playing && page === 'editor') {
    const clock = audioClock();
    currentTime = clock ? clock.currentTime : Math.min(project.duration, currentTime + (now - lastFrame) / 1000);
    const ended = Boolean(clock?.ended);
    if (timelineView.loop.enabled && (currentTime >= timelineView.loop.end || ended)) {
      currentTime = timelineView.loop.start;
      if (audioUrl) { audio.currentTime = currentTime; if (audio.paused) audio.play().catch(() => stop()); }
      if (backgroundAudioUrl) { backgroundAudio.currentTime = currentTime; if (backgroundAudio.paused) backgroundAudio.play().catch(() => {}); }
    } else if (auditionEnd !== null && currentTime >= auditionEnd) {
      currentTime = auditionEnd;
      if (audioUrl) audio.currentTime = currentTime;
      if (backgroundAudioUrl) backgroundAudio.currentTime = currentTime;
      stop(); auditionEnd = null;
    } else if (currentTime >= project.duration || ended) { stop(); }
    if (playing && audioUrl && backgroundAudioUrl && Math.abs(backgroundAudio.currentTime - audio.currentTime) > .08) backgroundAudio.currentTime = audio.currentTime;
    updatePlayback();
  }
  lastFrame = now; requestAnimationFrame(frame);
}
initializeLibrary(); requestAnimationFrame(frame);
