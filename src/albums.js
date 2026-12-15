import { api, performJob, uploadMedia } from './workflow.js';
import { escape, time } from './ui-format.js';

const fixed = (value, unit) => Number.isFinite(value) ? value.toFixed(1) + unit : '—';

const send = (endpoint, body, method = 'POST') => api(endpoint, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});

export async function renderAlbums({ app, sidebar, toast, isActive }) {
  let records;
  let sources;
  try {
    [{ albums: records }, { sources }] = await Promise.all([api('/api/albums'), api('/api/sources')]);
  } catch (error) {
    if (isActive()) toast(error.message);
    return;
  }
  if (!isActive()) return;
  let selected = records[0];
  app.innerHTML = `${sidebar}<main class="dashboard sources-page"><header class="page-header"><h1>Album Studio</h1></header>
    <div class="source-form-row"><form data-album-create class="source-form-row"><label class="control-label">Tên album<input name="title" required maxlength="160"></label><button class="button primary">Tạo album</button></form>
    <label class="control-label">Album<select data-album-select></select></label></div>
    <section data-album-editor></section></main>`;
  const main = app.querySelector('main');
  const select = main.querySelector('[data-album-select]');
  const panel = main.querySelector('[data-album-editor]');
  const approved = sources.filter(source => source.approvedVersionId);
  const endpoints = suffix => `/api/albums/${selected.id}${suffix ?? ''}`;
  const store = album => {
    records = [album, ...records.filter(item => item.id !== album.id)];
    selected = album;
    render();
  };

  function render() {
    select.innerHTML = records.map(album => `<option value="${escape(album.id)}" ${album.id === selected?.id ? 'selected' : ''}>${escape(album.title)}</option>`).join('');
    select.disabled = !records.length;
    if (!selected) {
      panel.innerHTML = '<p>Chưa có album. Đặt tên để bắt đầu.</p>';
      return;
    }
    const numeric = (track, name, label) => `<label class="control-label">${label} (s)<input data-field="${name}" type="number" min="0" max="30" step="0.01" value="${track[name]}" required></label>`;
    panel.innerHTML = `<form class="source-process-form" data-album-form>
      <div class="source-form-row"><label class="control-label">Tên album<input name="title" required maxlength="160" value="${escape(selected.title)}"></label>
      <label class="control-label">Nghệ sĩ<input name="artist" maxlength="160" value="${escape(selected.artist)}"></label></div>
      <div data-album-tracks>${selected.tracks.map((track, index) => `<fieldset class="source-note" data-track="${escape(track.id)}">
        <legend>Bài ${index + 1} · Version đã khóa</legend>
        <div class="source-form-row"><label class="control-label">Tên bài<input data-field="title" required maxlength="160" value="${escape(track.title)}"></label>
        <span>${fixed(track.metrics?.lufs, ' LUFS')} · ${fixed(track.metrics?.truePeakDb, ' dBTP')}</span>
        <button type="button" class="button quiet small" data-album-move="-1" aria-label="Đưa bài lên">↑</button>
        <button type="button" class="button quiet small" data-album-move="1" aria-label="Đưa bài xuống">↓</button>
        <button type="button" class="button quiet small" data-album-remove>Bỏ khỏi danh sách</button></div>
        <div class="source-form-row">${numeric(track, 'fadeIn', 'Fade vào')}${numeric(track, 'fadeOut', 'Fade ra')}${numeric(track, 'gap', 'Khoảng nghỉ sau bài')}${numeric(track, 'crossfade', 'Chồng với bài sau')}
        <label class="control-label">Loudness của bài<select data-field="targetLufs"><option value="">Giữ loudness</option>${[-23, -16, -14].map(level => `<option value="${level}" ${track.targetLufs === level ? 'selected' : ''}>${level} LUFS</option>`).join('')}</select></label></div>
      </fieldset>`).join('') || '<p>Thêm một version đã duyệt từ Nguồn nhạc.</p>'}</div>
      <button class="button primary">Lưu album</button></form>
      <section class="source-process-form"><div class="source-form-row"><label class="control-label">Master đã duyệt<select data-album-source>${approved.map(source => `<option value="${escape(source.id)}">${escape(source.title)}</option>`).join('')}</select></label>
      <button class="button quiet" data-album-lock ${approved.length ? '' : 'disabled'}>Thêm bản đã khóa</button></div>
      <div class="source-form-row">
      <label class="control-label">Phiên bản<select data-album-edition><option value="clean">Clean Master</option><option value="radio">Radio Edition · -16 LUFS</option></select></label>
      <label class="control-label">Định dạng<select data-album-format><option value="flac">FLAC 24-bit</option><option value="wav24">WAV 24-bit</option></select></label>
      <label><input type="checkbox" data-album-video> Video đầy đủ 1080p</label><label><input type="checkbox" data-album-preview> Preview MP4</label>
      <label class="control-label">Preview từ (giây)<input type="number" min="0" step="0.01" value="0" data-album-preview-start></label>
      <label class="control-label">Preview đến (giây)<input type="number" min="0.5" step="0.01" value="15" data-album-preview-end></label><label class="control-label">Ảnh nền video<input type="file" accept="image/png,image/jpeg,image/webp" data-album-background></label>
      <button class="button primary" data-album-render ${selected.tracks.length ? '' : 'disabled'}>Xuất album</button></div>
      <div data-album-result aria-live="polite"></div></section>`;
  }

  function edit() {
    const form = panel.querySelector('[data-album-form]');
    if (!form.reportValidity()) return null;
    return { title: form.elements.title.value, artist: form.elements.artist.value, revision: selected.revision,
      tracks: [...form.querySelectorAll('[data-track]')].map(row => {
        const field = name => row.querySelector(`[data-field=${name}]`);
        return { id: row.dataset.track, title: field('title').value,
          ...Object.fromEntries(['fadeIn', 'fadeOut', 'gap', 'crossfade'].map(name => [name, field(name).valueAsNumber])),
          targetLufs: field('targetLufs').value ? Number(field('targetLufs').value) : null
        };
      }) };
  }
  async function save() {
    const value = edit();
    return value && send(endpoints(), value, 'PATCH');
  }

  select.onchange = () => { selected = records.find(album => album.id === select.value); render(); };
  main.querySelector('[data-album-create]').onsubmit = async event => {
    event.preventDefault();
    try {
      const form = event.currentTarget;
      const album = await send('/api/albums', { title: form.elements.title.value });
      form.reset();
      if (isActive()) store(album);
    } catch (error) { toast(error.message); }
  };
  panel.onsubmit = async event => {
    event.preventDefault();
    try { const album = await save(); if (album && isActive()) store(album); }
    catch (error) { toast(error.message); }
  };
  panel.onclick = async event => {
    const download = event.target.closest('a[download]');
    if (download) { event.stopPropagation(); return; }
    const chapter = event.target.closest('[data-chapter]');
    if (chapter) {
      const player = panel.querySelector('audio');
      const seconds = Number(chapter.dataset.chapter);
      player.ontimeupdate = null;
      player.currentTime = chapter.hasAttribute('data-transition') ? Math.max(0, seconds - 2) : seconds;
      if (chapter.hasAttribute('data-transition')) {
        player.ontimeupdate = () => {
          if (player.currentTime < seconds + 3) return;
          player.pause();
          player.ontimeupdate = null;
        };
        player.play().catch(error => toast(error.message));
      }
      return;
    }
    const move = event.target.closest('[data-album-move]');
    const remove = event.target.closest('[data-album-remove]');
    if (move || remove) {
      const row = event.target.closest('[data-track]');
      if (remove) row.remove();
      else if (Number(move.dataset.albumMove) < 0 && row.previousElementSibling) row.before(row.previousElementSibling);
      else if (Number(move.dataset.albumMove) > 0 && row.nextElementSibling) row.after(row.nextElementSibling);
      return;
    }
    const button = event.target.closest('[data-album-lock], [data-album-render]');
    if (!button) return;
    button.disabled = true;
    try {
      const album = await save();
      if (!album || !isActive()) return;
      if (button.hasAttribute('data-album-lock')) {
        const id = panel.querySelector('[data-album-source]').value;
        const source = await api(`/api/sources/${id}`);
        const locked = await send(endpoints('/lock'), { revision: album.revision, sourceRevision: source.revision,
          sourceId: source.id, versionId: source.approvedVersionId });
        store(locked);
      } else {
        const format = panel.querySelector('[data-album-format]').value;
        const edition = panel.querySelector('[data-album-edition]').value;
        const video = panel.querySelector('[data-album-video]').checked;
        selected = album;
        records = records.map(record => record.id === album.id ? album : record);
        const videoPreview = panel.querySelector('[data-album-preview]').checked ? {
          start: panel.querySelector('[data-album-preview-start]').valueAsNumber,
          end: panel.querySelector('[data-album-preview-end]').valueAsNumber
        } : undefined;
        const coverFile = (video || videoPreview) && panel.querySelector('[data-album-background]').files[0];
        const cover = coverFile ? await uploadMedia(coverFile, { temporary: true }) : null;
        let job;
        try {
          job = await performJob('album-render', { endpoint: endpoints('/render'), revision: album.revision, edition, format, video, videoPreview, backgroundAssetId: cover?.id });
        } finally {
          if (cover) await api(`/api/media/${cover.id}`, { method: 'DELETE' }).catch(() => {});
        }
        if (job?.state !== 'done' || !isActive()) return;
        const { report, audioUrl, reportUrl, videoUrl, videoPreviewUrl, extension } = job.result;
        panel.querySelector('[data-album-result]').innerHTML = `<h2>${edition === 'radio' ? 'Radio Edition' : 'Clean Master'}</h2>
          <p>${fixed(report.qc.lufs, ' LUFS')} · ${fixed(report.qc.truePeakDb, ' dBTP')} · ${time(report.qc.duration)}</p>
          <audio controls preload="metadata" src="${escape(audioUrl)}"></audio>
          <p><a class="button quiet" download="album.${escape(extension)}" href="${escape(audioUrl)}">Tải audio</a>
          <a class="button quiet" download="album-qc.json" href="${escape(reportUrl)}">Tải chapters và QC</a>
          ${videoUrl ? `<a class="button quiet" download="album.mp4" href="${escape(videoUrl)}">Tải MP4 đầy đủ</a>` : ''}
          ${videoPreviewUrl ? `<a class="button quiet" download="album-preview.mp4" href="${escape(videoPreviewUrl)}">Tải preview MP4</a>` : ''}</p>
          <ol>${report.chapters.map((item, index) => `<li><button class="button quiet small" data-chapter="${item.start}">${time(item.start)} · ${escape(item.title)}</button>${index ? `<button class="button quiet small" data-chapter="${item.start}" data-transition>Nghe chuyển đoạn</button>` : ''}</li>`).join('')}</ol>`;
      }
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  };
  render();
}
