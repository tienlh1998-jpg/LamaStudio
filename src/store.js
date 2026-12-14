import { normalizeTrackVolume } from './audio-mix.js';

export const storageKey = 'luma-studio-projects-v1';
export const makeId = () => globalThis.crypto.randomUUID();
export const validId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
export const draftKey = 'luma-active-draft-v1';
let recoveryNotice = '';
const recoveredDraftBases = new Map();
export const fonts = ['Segoe UI', 'Arial', 'Tahoma', 'Verdana', 'Calibri', 'Cambria', 'Candara', 'Corbel', 'Ebrima', 'Bahnschrift', 'Georgia', 'Times New Roman', 'Courier New'];
export const lyricAnimations = ['none', 'fade', 'slideUp', 'slideDown', 'zoom', 'blur', 'typewriter', 'wave', 'pulse', 'glow', 'karaokePop', 'wordRise'];
export const overlayAnimations = ['none', 'fade', 'slideUp', 'slideDown', 'zoom', 'blur', 'typewriter', 'pulse', 'glow', 'float'];
export const backgroundAnimations = ['none', 'kenburnsIn', 'kenburnsOut', 'panLeft', 'panRight', 'panUp', 'float', 'drift'];

export function defaultOverlay(duration = 208) {
  return { type: 'none', text: '', asset: '', name: '', start: 0, end: duration, x: 50, y: 50, width: 40, opacity: 100, fontSize: 36, color: '#ffffff', fontFamily: 'Segoe UI', textAlign: 'center', fontWeight: 600, letterSpacing: 0, lineHeight: 1.3, animation: 'none' };
}

export function normalizeOverlay(value, duration) {
  const result = defaultOverlay(duration);
  if (!value || typeof value !== 'object') return result;
  if (['none', 'text', 'image'].includes(value.type)) result.type = value.type;
  if (typeof value.text === 'string') result.text = value.text.slice(0, 2000);
  if (validId(value.asset)) result.asset = value.asset;
  if (typeof value.name === 'string') result.name = value.name.slice(0, 200);
  result.start = Number.isFinite(value.start) ? Math.max(0, Math.min(duration, value.start)) : 0;
  result.end = Number.isFinite(value.end) ? Math.max(0, Math.min(duration, value.end)) : duration;
  if (result.end <= result.start) { result.start = 0; result.end = duration; }
  result.x = Number.isFinite(value.x) ? Math.max(0, Math.min(100, value.x)) : 50;
  result.y = Number.isFinite(value.y) ? Math.max(0, Math.min(100, value.y)) : 50;
  result.width = Number.isFinite(value.width) ? Math.max(5, Math.min(100, value.width)) : 40;
  result.opacity = Number.isFinite(value.opacity) ? Math.max(0, Math.min(100, value.opacity)) : 100;
  result.fontSize = Number.isFinite(value.fontSize) ? Math.max(10, Math.min(96, value.fontSize)) : 36;
  if (typeof value.color === 'string') result.color = value.color.slice(0, 100);
  result.fontFamily = fonts.includes(value.fontFamily) ? value.fontFamily : 'Segoe UI';
  result.textAlign = ['left', 'center', 'right'].includes(value.textAlign) ? value.textAlign : 'center';
  result.fontWeight = [400, 500, 600, 700, 800].includes(Number(value.fontWeight)) ? Number(value.fontWeight) : 600;
  result.letterSpacing = Number.isFinite(value.letterSpacing) ? Math.max(0, Math.min(10, value.letterSpacing)) : 0;
  result.lineHeight = Number.isFinite(value.lineHeight) ? Math.max(1, Math.min(2, value.lineHeight)) : 1.3;
  result.animation = overlayAnimations.includes(value.animation) ? value.animation : 'none';
  return result;
}

export function normalizeBackgroundSlides(value, duration = 208) {
  if (!Array.isArray(value)) return [];
  const result = []; const ids = new Set(); const count = Math.max(1, Math.min(12, value.length));
  const fallbackDuration = Math.max(1, duration / count);
  for (const item of value.slice(0, 12)) {
    if (!item || typeof item !== 'object' || !validId(item.asset)) continue;
    let id = validId(item.id) && !ids.has(item.id) ? item.id : makeId();
    ids.add(id);
    const length = Number.isFinite(item.duration) ? Math.max(1, Math.min(600, item.duration)) : fallbackDuration;
    result.push({ id, asset: item.asset, name: String(item.name || '').slice(0, 200), type: 'image', duration: length });
  }
  return result;
}

export function backgroundSlideTimeline(project) {
  const slides = normalizeBackgroundSlides(project.backgroundSlides, project.duration);
  if (!slides.length) return [];
  const timeline = []; let cursor = 0;
  for (const slide of slides) {
    const end = Math.min(project.duration, cursor + Math.max(1, slide.duration));
    if (end <= cursor + .001) continue;
    timeline.push({ ...slide, index: timeline.length, start: cursor, end, effectiveDuration: end - cursor });
    cursor = end;
  }
  if (timeline.length && cursor < project.duration - .001) {
    const last = timeline.at(-1); last.end = project.duration; last.effectiveDuration = last.end - last.start;
  }
  return timeline;
}

export function defaultVisualizer(duration = 208) {
  return { type: 'bars', start: 0, end: duration, x: 50, y: 88, size: 60, height: 14, count: 64, opacity: 88, color: '#9de5c7', colorMode: 'single', glow: true };
}

export function createProject({ title = 'Dự án chưa đặt tên', artist = '', lyrics = '', mode = 'lyric' } = {}) {
  return {
    id: makeId(), version: 1, title, artist, mode, updatedAt: Date.now(), duration: 208,
    audioVolume: 100, backgroundVolume: 100,
    audioName: '', audioSource: '', audioAsset: '', alignmentVocalAsset: '', backgroundName: '', backgroundAsset: '', backgroundType: 'image', backgroundSlides: [], backgroundAudioAsset: '', audioFromBackground: '', audioMuted: false, backgroundMuted: true, showSongInfo: true, showWatermark: true, watermarkText: 'Minh Âm M.I', overlay: defaultOverlay(), template: 'aurora', aspectRatio: '16:9', visualizer: defaultVisualizer(), alignment: null,
    style: { fontFamily: 'Segoe UI', fontSize: 42, color: '#ffffff', accent: '#9de5c7', position: 'bottom', uppercase: false, glow: false, opacity: 100, backgroundDim: 30, backgroundFit: 'cover', backgroundScale: 100, backgroundX: 0, backgroundY: 0, backgroundBrightness: 100, backgroundContrast: 100, backgroundSaturation: 100, backgroundBlur: 0, backgroundAnimation: 'none', backgroundTransition: 'fade', backgroundTransitionDuration: 0.6, visualizer: true, lyricOffsetX: 0, lyricOffsetY: 0, lyricAnimation: 'none' },
    lines: lyrics.trim().split(/\r?\n/).filter(line => line.trim()).map((text, index) => ({ id: makeId(), text: text.trim(), start: index * 6 + 8, end: index * 6 + 13 }))
  };
}

export const demoProject = () => {
  const project = createProject({ title: 'Giữa những khoảng trời', artist: 'Dự án trải nghiệm', lyrics: 'Có những chiều thành phố bỗng dịu dàng\nTa đi qua những mùa thương rất khẽ\nGiữ một chút nắng trong tim còn trẻ\nĐể ngày mai lại thấy những bình yên\nDẫu con đường còn xa phía chân trời\nMình cứ bước theo lời ca đang gọi' });
  project.demo = true;
  project.audioSource = 'demo';
  project.duration = 64;
  project.visualizer.end = 64;
  return project;
};

export function validateProject(value) {
  if (!value || value.version !== 1 || typeof value.title !== 'string' || !Array.isArray(value.lines) || value.lines.length > 10000 || !value.style) throw new Error('File không đúng định dạng dự án Minh Âm Studio v1.');
  if (!Number.isFinite(value.duration) || value.duration <= 0) throw new Error('Thời lượng dự án không hợp lệ.');
  const base = createProject();
  const identifiers = new Set();
  const style = { ...base.style, ...Object.fromEntries(Object.keys(base.style).filter(key => typeof value.style[key] === typeof base.style[key]).map(key => [key, value.style[key]])) };
  style.lyricOffsetX = Number.isFinite(style.lyricOffsetX) ? Math.max(-25, Math.min(25, style.lyricOffsetX)) : 0;
  style.lyricOffsetY = Number.isFinite(style.lyricOffsetY) ? Math.max(-25, Math.min(25, style.lyricOffsetY)) : 0;
  style.lyricAnimation = lyricAnimations.includes(style.lyricAnimation) ? style.lyricAnimation : 'none';
  const backgroundRanges = { backgroundScale: [100, 160], backgroundX: [-50, 50], backgroundY: [-50, 50], backgroundBrightness: [50, 150], backgroundContrast: [50, 150], backgroundSaturation: [0, 200], backgroundBlur: [0, 12], backgroundTransitionDuration: [.2, 2] };
  for (const [key, [min, max]] of Object.entries(backgroundRanges)) style[key] = Number.isFinite(style[key]) ? Math.max(min, Math.min(max, style[key])) : base.style[key];
  style.backgroundFit = ['cover', 'contain'].includes(style.backgroundFit) ? style.backgroundFit : 'cover';
  style.backgroundAnimation = backgroundAnimations.includes(style.backgroundAnimation) ? style.backgroundAnimation : 'none';
  style.backgroundTransition = ['cut', 'fade'].includes(style.backgroundTransition) ? style.backgroundTransition : 'fade';
  const identifier = value => { const result = validId(value) && !identifiers.has(value) ? value : makeId(); identifiers.add(result); return result; };
  return {
    ...base, id: validId(value.id) ? value.id : makeId(), updatedAt: Number.isFinite(value.updatedAt) && value.updatedAt > 0 ? value.updatedAt : Date.now(), title: value.title.slice(0, 200), artist: String(value.artist || '').slice(0, 200), mode: value.mode === 'karaoke' ? 'karaoke' : 'lyric',
    duration: value.duration, audioName: String(value.audioName || ''), backgroundName: String(value.backgroundName || ''),
    backgroundType: value.backgroundType === 'video' || (!value.backgroundType && /\.(mp4|webm)$/i.test(String(value.backgroundName || ''))) ? 'video' : 'image',
    template: ['aurora', 'ember', 'midnight', 'neon', 'ocean', 'vinyl', 'minimal', 'city', 'blossom', 'noir', 'paper', 'forest', 'sunrise'].includes(value.template) ? value.template : 'aurora',
    demo: value.demo === true,
    audioSource: value.audioSource === 'demo' || (value.demo === true && !value.audioName) ? 'demo' : '',
    audioAsset: /^[a-f0-9-]{36}$/.test(value.audioAsset) ? value.audioAsset : '',
    alignmentVocalAsset: /^[a-f0-9-]{36}$/.test(value.alignmentVocalAsset) ? value.alignmentVocalAsset : '',
    backgroundAsset: /^[a-f0-9-]{36}$/.test(value.backgroundAsset) ? value.backgroundAsset : '',
    backgroundSlides: normalizeBackgroundSlides(value.backgroundSlides, value.duration),
    backgroundAudioAsset: /^[a-f0-9-]{36}$/.test(value.backgroundAudioAsset) ? value.backgroundAudioAsset : '',
    audioFromBackground: /^[a-f0-9-]{36}$/.test(value.audioFromBackground) ? value.audioFromBackground : '',
    audioMuted: value.audioMuted === true,
    backgroundMuted: value.backgroundMuted !== false,
    audioVolume: normalizeTrackVolume(value.audioVolume),
    backgroundVolume: normalizeTrackVolume(value.backgroundVolume),
    showSongInfo: value.showSongInfo !== false,
    showWatermark: value.showWatermark !== false,
    watermarkText: typeof value.watermarkText === 'string' ? value.watermarkText.slice(0, 200) : 'Minh Âm M.I',
    overlay: normalizeOverlay(value.overlay, value.duration),
    alignment: value.alignment && typeof value.alignment.engine === 'string' ? { engine: value.alignment.engine, reviewCount: Number(value.alignment.reviewCount) || 0 } : null,
    aspectRatio: ['16:9', '9:16', '1:1'].includes(value.aspectRatio) ? value.aspectRatio : '16:9',
    visualizer: normalizeVisualizer(value.visualizer, value.duration),
    style,
    lines: value.lines.map(line => {
      if (typeof line.text !== 'string' || !Number.isFinite(line.start) || !Number.isFinite(line.end) || line.start < 0 || line.end <= line.start) throw new Error('Thời gian của câu lời không hợp lệ.');
      const words = Array.isArray(line.words) ? line.words.map(word => {
        if (typeof word.text !== 'string' || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < 0 || word.end <= word.start) throw new Error('Thời gian của từ không hợp lệ.');
        return { id: identifier(word.id), text: word.text, start: word.start, end: word.end, review: word.review === true, source: word.source === 'omni-ctc' ? 'omni-ctc' : 'manual' };
      }) : [];
      return { id: identifier(line.id), text: line.text, start: line.start, end: line.end, words };
    })
  };
}

export function normalizeVisualizer(value, duration) {
  const defaults = defaultVisualizer(duration);
  const result = { ...defaults };
  const ranges = { start: [0, duration], end: [0, duration], x: [0, 100], y: [0, 100], size: [10, 100], height: [3, 40], count: [8, 96], opacity: [0, 100] };
  for (const [key, [min, max]] of Object.entries(ranges)) {
    if (Number.isFinite(value?.[key])) result[key] = Math.max(min, Math.min(max, value[key]));
  }
  if (result.end <= result.start) { result.start = 0; result.end = duration; }
  if (['bars', 'mirror', 'line', 'ring', 'spectrum', 'multiRing', 'radial', 'particles', 'oscilloscope', 'blocks', 'dots', 'circularBars', 'ribbon', 'spiral'].includes(value?.type)) result.type = value.type;
  if (/^#[0-9a-f]{6}$/i.test(value?.color)) result.color = value.color;
  if (['single', 'rainbow', 'sunset', 'ocean', 'aurora'].includes(value?.colorMode)) result.colorMode = value.colorMode;
  result.glow = value?.glow === true;
  return result;
}

export function loadProjects() {
  let projects = [];
  for (const key of [storageKey, storageKey + '.previous']) {
    try {
      const values = JSON.parse(localStorage.getItem(key) || 'null'); if (!Array.isArray(values)) continue;
      for (const value of values) { try { projects.push(validateProject(value)); } catch { recoveryNotice = 'Một mục lỗi đã được bỏ qua; các dự án hợp lệ vẫn được giữ.'; } }
      if (key.endsWith('.previous')) recoveryNotice = 'Đã khôi phục danh sách dự án từ bản dự phòng trong trình duyệt.';
      break;
    } catch { recoveryNotice = 'Bộ nhớ dự án trong trình duyệt cần được khôi phục.'; }
  }
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey) || 'null');
    if (draft?.project) {
      const value = validateProject(draft.project); value.updatedAt = Math.max(value.updatedAt, Number(draft.capturedAt) || 0);
      const index = projects.findIndex(project => project.id === value.id);
      if (index < 0 || projectFingerprint(value) !== projectFingerprint(projects[index])) {
        if (index < 0) projects.unshift(value); else projects[index] = value;
        recoveryNotice = 'Đã lấy lại bản chỉnh sửa gần nhất từ bản nháp trình duyệt.';
      }
      if (projects.some(project => project.id === value.id && projectFingerprint(project) === projectFingerprint(value))) recoveredDraftBases.set(value.id, { revision: validId(draft.base?.revision) ? draft.base.revision : null, savedHash: typeof draft.base?.savedHash === 'string' ? draft.base.savedHash : null, dirty: true });
    }
  } catch {}
  return projects;
}

export function saveProjects(projects) {
  const existing = localStorage.getItem(storageKey);
  if (existing) { try { if (Array.isArray(JSON.parse(existing))) localStorage.setItem(storageKey + '.previous', existing); } catch {} }
  localStorage.setItem(storageKey, JSON.stringify(projects));
}

export function saveDraft(project, base) { localStorage.setItem(draftKey, JSON.stringify({ capturedAt: Date.now(), project, base: base ? { revision: base.revision || null, savedHash: base.savedHash || null } : null })); }
export function cacheRecoveryNotice() { return recoveryNotice; }
export function recoveredDraftBase(id) { return recoveredDraftBases.get(id); }
export function projectFingerprint(project) {
  const value = validateProject(project); value.updatedAt = 0;
  const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
  return JSON.stringify(stable(value));
}
