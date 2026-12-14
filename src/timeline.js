import { adjustWord, wordContext, refreshReviewCount } from './editing.js';

const escapeText = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const stamp = (seconds, precise = false) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(precise ? 1 : 0).padStart(precise ? 4 : 2, '0')}`;

export class TimelineEditor {
  constructor(context, view) {
    this.context = context; this.view = view; this.drag = null;
    this.root = document.querySelector('.timeline'); this.scroller = this.root.querySelector('.timeline-scroll');
    this.content = document.createElement('div'); this.content.className = 'timeline-content';
    while (this.scroller.firstChild) this.content.append(this.scroller.firstChild);
    this.scroller.append(this.content);
    this.root.querySelector('.timeline-toolbar').insertAdjacentHTML('beforeend', '<div class="timeline-zoom"><button id="zoom-out" aria-label="Thu nhỏ timeline" title="Thu nhỏ (-)">−</button><input id="timeline-zoom" type="range" min="0" max="6" step="0.25" value="0" aria-label="Độ phóng đại timeline"><button id="zoom-in" aria-label="Phóng to timeline" title="Phóng to (+)">+</button><output id="zoom-value">1×</output><button id="zoom-fit" title="Xem cả bài">Cả bài</button><button id="zoom-line" title="Phóng to câu đang chọn (F)">Vừa câu</button></div>');
    this.root.querySelector('.timeline-toolbar').insertAdjacentHTML('afterend', '<div class="loop-toolbar"><label class="loop-toggle"><input id="loop-enabled" type="checkbox"> Lặp đoạn</label><label>Từ <input id="loop-start" type="number" min="0" step="0.01" aria-label="Bắt đầu đoạn lặp"></label><span>→</span><label>đến <input id="loop-end" type="number" min="0" step="0.01" aria-label="Kết thúc đoạn lặp"></label><span>giây</span><button id="loop-selection">Lấy vùng đã chọn</button><button id="shortcut-help" title="Phím tắt (?)">Phím tắt</button></div>');
    this.root.querySelector('.lyrics-track').closest('.track').insertAdjacentHTML('afterend', '<div class="track word-timing-track"><label>Từ <small id="word-track-count"></small></label><div id="word-timeline" aria-label="Timeline từng từ của câu đang chọn"></div></div>');
    this.seek = this.root.querySelector('#seek-area');
    this.seek.insertAdjacentHTML('afterbegin', '<div id="loop-range"></div>');
    this.seek.setAttribute('role', 'slider'); this.seek.setAttribute('tabindex', '0'); this.seek.setAttribute('aria-label', 'Vị trí phát'); this.seek.setAttribute('aria-valuemin', '0');
    const track = this.root.querySelector('.audio-track'); const label = track.querySelector('span'); this.waveform = document.createElement('canvas'); this.waveform.className = 'timeline-waveform'; this.waveform.setAttribute('aria-label', 'Waveform âm thanh theo vùng timeline'); track.replaceChildren(this.waveform, label);
    this.bindControls(); this.resizeObserver = new ResizeObserver(() => this.layout()); this.resizeObserver.observe(this.scroller);
    this.layout(); this.scroller.scrollLeft = view.scrollLeft; this.render();
  }
  destroy() { this.cancelDrag(); this.destroyed = true; this.resizeObserver.disconnect(); if (this.paintRequest) cancelAnimationFrame(this.paintRequest); }
  bindControls() {
    this.root.querySelector('#zoom-in').onclick = () => this.setZoom(this.view.zoom + .5);
    this.root.querySelector('#zoom-out').onclick = () => this.setZoom(this.view.zoom - .5);
    this.root.querySelector('#zoom-fit').onclick = () => { this.setZoom(0); this.scroller.scrollLeft = 0; };
    this.root.querySelector('#zoom-line').onclick = () => this.fitSelection();
    this.root.querySelector('#timeline-zoom').oninput = event => this.setZoom(Number(event.target.value));
    this.scroller.addEventListener('scroll', () => {
      this.view.scrollLeft = this.scroller.scrollLeft;
      if (!this.paintRequest) this.paintRequest = requestAnimationFrame(() => { this.paintRequest = null; if (!this.destroyed) this.drawWaveform(); });
    }, { passive: true });
    this.root.querySelector('#loop-enabled').onchange = event => {
      this.view.loop.enabled = event.target.checked;
      if (this.view.loop.enabled && this.view.loop.end <= this.view.loop.start) this.useSelection();
      this.renderLoop(); this.context.onLoopChange();
    };
    for (const key of ['start', 'end']) this.root.querySelector(`#loop-${key}`).onchange = event => {
      const value = Number(event.target.value); const loop = { ...this.view.loop, [key]: value };
      if (event.target.value === '' || !Number.isFinite(value) || loop.start < 0 || loop.end <= loop.start || loop.end > this.context.getProject().duration) this.context.notify('Đoạn lặp cần 0 ≤ bắt đầu < kết thúc ≤ thời lượng nhạc.');
      else Object.assign(this.view.loop, loop);
      this.renderLoop(); this.context.onLoopChange();
    };
    this.root.querySelector('#loop-selection').onclick = () => this.useSelection();
    this.root.querySelector('#shortcut-help').onclick = () => this.context.showShortcuts();
    const lane = this.root.querySelector('#word-timeline');
    lane.addEventListener('pointerdown', event => this.startDrag(event));
    lane.addEventListener('click', event => {
      const clip = event.target.closest('[data-timeline-word]'); if (!clip || this.suppressClick) return;
      this.context.auditionWord(clip.dataset.lineId, clip.dataset.timelineWord);
    });
    lane.addEventListener('keydown', event => {
      const clip = event.target.closest('[data-timeline-word]'); if (!clip) return;
      if (!['ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === 'Enter' || event.key === ' ') { this.context.auditionWord(clip.dataset.lineId, clip.dataset.timelineWord); return; }
      const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? .1 : .02); const edge = event.target.dataset.wordHandle;
      const { word } = wordContext(this.context.getProject(), clip.dataset.lineId, clip.dataset.timelineWord);
      if (adjustWord(this.context.getProject(), clip.dataset.lineId, clip.dataset.timelineWord, edge ? { [edge]: word[edge] + delta } : { delta }, true)) {
        this.context.selectWord(clip.dataset.lineId, clip.dataset.timelineWord);
        this.context.commit(`word-key:${word.id}`);
        const next = this.root.querySelector(`[data-timeline-word="${word.id}"]`);
        (edge ? next?.querySelector(`[data-word-handle="${edge}"]`) : next)?.focus({ preventScroll: true });
      }
    });
  }
  layout() {
    this.content.style.width = `${Math.max(1, 2 ** this.view.zoom) * 100}%`;
    const height = Math.max(0, this.content.offsetHeight - 26);
    this.root.querySelector('#playhead').style.height = `${height}px`; this.root.querySelector('#loop-range').style.height = `${height}px`;
    this.drawWaveform();
  }
  drawWaveform() {
    if (!this.waveform) return;
    const labelWidth = this.root.querySelector('.ruler>span').getBoundingClientRect().width;
    const width = Math.max(1, Math.round(this.scroller.clientWidth - labelWidth)); const height = 49;
    if (this.waveform.width !== width || this.waveform.height !== height) { this.waveform.width = width; this.waveform.height = height; }
    this.waveform.style.transform = `translateX(${this.scroller.scrollLeft}px)`;
    this.waveform.style.width = `${width}px`; this.waveform.style.height = `${height}px`;
    const label = this.root.querySelector('.audio-track>span'); label.style.transform = `translateX(${this.scroller.scrollLeft}px)`; label.style.maxWidth = `${Math.max(20, width - 10)}px`;
    const context = this.waveform.getContext('2d'); context.clearRect(0, 0, width, height);
    const peaks = this.context.getPeaks(); context.fillStyle = '#92b494'; context.globalAlpha = .6;
    const axisWidth = this.seek.getBoundingClientRect().width;
    if (!peaks?.length) { context.fillRect(0, height / 2, width, 1); return; }
    for (let pixel = 0; pixel < width; pixel++) {
      const first = Math.floor((this.scroller.scrollLeft + pixel) / axisWidth * peaks.length); const last = Math.max(first + 1, Math.ceil((this.scroller.scrollLeft + pixel + 1) / axisWidth * peaks.length));
      let peak = 0; for (let index = Math.max(0, first); index < Math.min(peaks.length, last); index++) peak = Math.max(peak, peaks[index]);
      const amplitude = Math.max(1, Math.min(height - 5, peak * height * .9)); context.fillRect(pixel, (height - amplitude) / 2, 1, amplitude);
    }
  }
  setZoom(value, anchorTime) {
    const duration = this.context.getProject().duration;
    const labelWidth = this.root.querySelector('.ruler>span').getBoundingClientRect().width;
    const centerTime = anchorTime ?? (this.scroller.scrollLeft + (this.scroller.clientWidth - labelWidth) / 2) / this.seek.getBoundingClientRect().width * duration;
    this.view.zoom = Math.max(0, Math.min(6, value)); this.layout();
    this.root.querySelector('#timeline-zoom').value = this.view.zoom;
    this.root.querySelector('#zoom-value').textContent = `${(2 ** this.view.zoom).toFixed(1).replace('.0', '')}×`;
    this.scroller.scrollLeft = centerTime / duration * this.seek.getBoundingClientRect().width - (this.scroller.clientWidth - labelWidth) / 2;
    this.renderRuler();
  }
  fitSelection() {
    const project = this.context.getProject(); const line = project.lines.find(item => item.id === this.context.getSelection().lineId);
    if (!line) return;
    const labelWidth = this.root.querySelector('.ruler>span').getBoundingClientRect().width;
    const viewport = Math.max(1, this.scroller.clientWidth); const factor = ((viewport - labelWidth) * project.duration / Math.max(.2, line.end - line.start + .8) + labelWidth) / viewport;
    this.setZoom(Math.log2(factor), (line.start + line.end) / 2);
  }
  renderRuler() {
    const duration = this.context.getProject().duration; const ideal = duration / (8 * 2 ** this.view.zoom);
    const step = [.01, .02, .05, .1, .2, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find(value => value >= ideal) || 600;
    this.seek.querySelectorAll('span').forEach(span => span.remove());
    for (let seconds = 0; seconds <= duration + .0001; seconds += step) {
      const tick = document.createElement('span'); tick.className = 'timeline-tick'; tick.style.left = `${seconds / duration * 100}%`; tick.style.transform = seconds === 0 ? 'none' : seconds + step > duration ? 'translateX(-100%)' : 'translateX(-50%)'; tick.textContent = stamp(seconds, step < 1); this.seek.append(tick);
    }
    this.seek.setAttribute('aria-valuemax', String(duration));
  }
  render() {
    const project = this.context.getProject(); const selection = this.context.getSelection(); const line = project.lines.find(item => item.id === selection.lineId);
    this.root.querySelector('#word-track-count').textContent = line ? `câu ${project.lines.indexOf(line) + 1}` : '';
    this.root.querySelector('#word-timeline').innerHTML = line?.words?.length ? line.words.map(word => `<div role="button" tabindex="0" class="word-timeline-clip ${word.id === selection.wordId ? 'selected' : ''} ${word.review ? 'needs-review' : ''}" data-timeline-word="${word.id}" data-line-id="${line.id}" title="${escapeText(word.text)} · ${word.start.toFixed(2)}–${word.end.toFixed(2)}s" aria-label="${escapeText(word.text)}: ${word.start.toFixed(2)} đến ${word.end.toFixed(2)} giây" style="left:${word.start / project.duration * 100}%;width:${(word.end - word.start) / project.duration * 100}%"><span data-word-handle="start" tabindex="0" role="slider" aria-label="Kéo điểm bắt đầu ${escapeText(word.text)}" aria-valuenow="${word.start}" aria-valuemin="0" aria-valuemax="${word.end}"></span><strong>${escapeText(word.text)}</strong><span data-word-handle="end" tabindex="0" role="slider" aria-label="Kéo điểm kết thúc ${escapeText(word.text)}" aria-valuenow="${word.end}" aria-valuemin="${word.start}" aria-valuemax="${project.duration}"></span></div>`).join('') : '<span class="word-track-empty">Chọn câu có timing từng từ · dùng “Vừa câu” để chỉnh chính xác</span>';
    this.root.querySelector('#timeline-zoom').value = this.view.zoom;
    this.root.querySelector('#zoom-value').textContent = `${(2 ** this.view.zoom).toFixed(1).replace('.0', '')}×`;
    this.renderRuler(); this.renderLoop(); this.layout(); this.updateTime(this.context.getTime(), false);
  }
  renderLoop() {
    const duration = this.context.getProject().duration; const loop = this.view.loop;
    loop.start = Math.max(0, Math.min(duration, loop.start)); loop.end = Math.max(loop.start, Math.min(duration, loop.end));
    if (loop.end <= loop.start) loop.enabled = false;
    this.root.querySelector('#loop-enabled').checked = loop.enabled;
    for (const key of ['start', 'end']) { const input = this.root.querySelector(`#loop-${key}`); input.value = +loop[key].toFixed(3); input.max = duration; }
    const overlay = this.root.querySelector('#loop-range'); overlay.style.left = `${loop.start / duration * 100}%`; overlay.style.width = `${(loop.end - loop.start) / duration * 100}%`; overlay.hidden = !loop.enabled;
  }
  useSelection() {
    const project = this.context.getProject(); const selection = this.context.getSelection(); const line = project.lines.find(item => item.id === selection.lineId);
    const word = line?.words?.find(item => item.id === selection.wordId); const selected = word || line;
    if (!selected) { this.context.notify('Chọn một câu hoặc từ trước.'); return; }
    Object.assign(this.view.loop, { start: selected.start, end: Math.min(project.duration, selected.end), enabled: true });
    this.renderLoop(); this.context.onLoopChange();
  }
  setLoopBoundary(key, time) {
    const loop = { ...this.view.loop, [key]: time };
    const duration = this.context.getProject().duration; const length = Math.max(.1, this.view.loop.end - this.view.loop.start);
    if (key === 'start' && loop.start >= loop.end) loop.end = Math.min(duration, loop.start + length);
    if (key === 'end' && loop.end <= loop.start) loop.start = Math.max(0, loop.end - length);
    if (loop.start >= loop.end || loop.end > duration || loop.start < 0) { this.context.notify('Điểm vào cần nằm trước điểm ra của đoạn lặp.'); return; }
    Object.assign(this.view.loop, loop); this.renderLoop(); this.context.onLoopChange();
  }
  toggleLoop() {
    if (!this.view.loop.enabled) this.useSelection();
    else { this.view.loop.enabled = false; this.renderLoop(); this.context.onLoopChange(); }
  }
  updateTime(time, follow) {
    this.seek.setAttribute('aria-valuenow', time.toFixed(3));
    if (!follow || this.drag || this.view.zoom === 0) return;
    const marker = this.root.querySelector('#playhead').getBoundingClientRect(); const bounds = this.scroller.getBoundingClientRect();
    if (marker.left > bounds.right - 25 || marker.left < bounds.left + 100) this.scroller.scrollLeft += marker.left - bounds.left - this.scroller.clientWidth / 3;
  }
  startDrag(event) {
    const clip = event.target.closest('[data-timeline-word]'); if (!clip || event.button !== 0) return;
    event.preventDefault(); event.stopPropagation(); this.context.pause();
    const project = this.context.getProject(); const { line, word } = wordContext(project, clip.dataset.lineId, clip.dataset.timelineWord);
    this.context.selectWord(line.id, word.id);
    const initial = { start: word.start, end: word.end }; const originalLine = JSON.parse(JSON.stringify(line));
    const state = { clip, lineId: line.id, wordId: word.id, originalLine, pointerId: event.pointerId, moved: false, changed: false };
    this.drag = state; const startX = event.clientX; const initialScroll = this.scroller.scrollLeft; const axisWidth = this.seek.getBoundingClientRect().width;
    const edge = event.target.dataset.wordHandle;
    clip.setPointerCapture(event.pointerId);
    const move = movement => {
      const pixels = movement.clientX - startX + this.scroller.scrollLeft - initialScroll;
      if (Math.abs(pixels) < 3 && !state.moved) return; state.moved = true;
      const delta = pixels / axisWidth * project.duration;
      try {
        const change = edge ? { [edge]: initial[edge] + delta } : { delta: initial.start + delta - word.start };
        state.changed = adjustWord(project, line.id, word.id, change, true) || state.changed;
        for (const element of this.root.querySelectorAll('[data-timeline-word]')) {
          const next = line.words.find(item => item.id === element.dataset.timelineWord);
          element.style.left = `${next.start / project.duration * 100}%`; element.style.width = `${(next.end - next.start) / project.duration * 100}%`; element.classList.toggle('selected', next.id === word.id);
        }
        this.context.preview();
        const bounds = this.scroller.getBoundingClientRect(); if (movement.clientX > bounds.right - 20) this.scroller.scrollLeft += 12; if (movement.clientX < bounds.left + 110) this.scroller.scrollLeft -= 12;
      } catch (error) { this.context.notify(error.message); }
    };
    const finish = ending => {
      clip.removeEventListener('pointermove', move); clip.removeEventListener('pointerup', finish); clip.removeEventListener('pointercancel', finish);
      this.drag = null;
      if (ending?.type === 'pointercancel') { const index = project.lines.findIndex(item => item.id === line.id); project.lines[index] = originalLine; refreshReviewCount(project); this.context.refresh(); return; }
      this.suppressClick = state.moved; setTimeout(() => { this.suppressClick = false; }, 0);
      if (state.changed) this.context.commit();
    };
    state.cancel = () => finish({ type: 'pointercancel' });
    clip.addEventListener('pointermove', move); clip.addEventListener('pointerup', finish); clip.addEventListener('pointercancel', finish);
  }
  cancelDrag() { this.drag?.cancel(); }
}
