import { effectPresetKey } from './effect-chain.js';
import { openTransitionPreview } from './album-transition.js';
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
  app.innerHTML = `${sidebar}<main class="dashboard sources-page album-studio"><header class="page-header"><h1>Album Studio</h1></header>
    <div class="album-card album-picker"><form data-album-create class="album-input-action"><label class="control-label">Tên album mới<input name="title" required maxlength="160"></label><button class="button primary">Tạo album</button></form>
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
    if (album.backupPending) toast('Album đã lưu. Bản dự phòng cần kiểm tra.');
  };

  function render() {
    select.innerHTML = records.map(album => `<option value="${escape(album.id)}" ${album.id === selected?.id ? 'selected' : ''}>${escape(album.title)}</option>`).join('');
    select.disabled = !records.length;
    if (!selected) {
      panel.innerHTML = '<p>Chưa có album. Đặt tên để bắt đầu.</p>';
      return;
    }
    if (selected.recovered) {
      panel.innerHTML = '<p role="status">Metadata album bị lỗi. Đã tìm thấy bản dự phòng. Khôi phục để tiếp tục chỉnh sửa hoặc xuất.</p><button type="button" data-album-restore>Khôi phục metadata album</button>';
      panel.querySelector('[data-album-restore]').onclick = async event => {
        event.currentTarget.disabled = true;
        try { store(await send(endpoints('/restore'), { revision: selected.revision })); }
        catch (error) { toast(error.message); if (panel.querySelector('[data-album-restore]')) panel.querySelector('[data-album-restore]').disabled = false; }
      };
      return;
    }
    const numeric = (track, name, label) => `<label class="control-label">${label} (s)<input data-field="${name}" type="number" min="0" max="30" step="0.01" value="${track[name]}" required></label>`;
    panel.innerHTML = `<details class="album-card"><summary>Danh sách take nháp</summary>
      <ol class="album-list">${(selected.draftTracks ?? []).map((track, index) => `<li><div><strong>${escape(track.title)}</strong><div class="album-track-meta">${escape(track.takeName)}${track.versionId ? ` · Version: ${escape(track.versionLabel || track.versionId)}` : ''}
        · ${fixed(track.lufs, ' LUFS')} · ${fixed(track.truePeakDb, ' dBTP')}</div></div>
        <div class="album-actions"><button class="button quiet small" type="button" data-draft-remove="${index}">Bỏ khỏi nháp</button>
        ${index < selected.draftTracks.length - 1 ? `<button class="button quiet small" type="button" data-draft-preview="${index}">Nghe chuyển bài nháp</button>` : ''}</div></li>`).join('')}</ol>
      <div class="album-fields album-input-action">
      <label class="control-label">Nguồn<select data-draft-source><option value="">Chọn nguồn</option>
        ${sources.map(source => `<option value="${escape(source.id)}">${escape(source.title)}</option>`).join('')}</select></label>
      <label class="control-label">Take hoặc version<select data-draft-take disabled></select></label>
      <button class="button quiet" type="button" data-draft-add disabled>Thêm vào danh sách nháp</button></div>
      ${selected.draftTracks?.length ? '<p class="muted small-text">Xử lý danh sách nháp trước khi xuất album.</p>' : ''}</details>
      <details class="album-card"><summary>Hồ sơ chất lượng album</summary><button class="button quiet" type="button" data-quality-profile>Đọc báo cáo hiện có</button>
        <div class="album-table" data-quality-result aria-live="polite"></div></details><form class="album-card" data-album-form>
      <h2>Danh sách bài đã khóa</h2>
      <div class="album-fields"><label class="control-label">Tên album<input name="title" required maxlength="160" value="${escape(selected.title)}"></label>
      <label class="control-label">Nghệ sĩ<input name="artist" maxlength="160" value="${escape(selected.artist)}"></label></div>
      <div data-album-tracks>${selected.tracks.map((track, index) => `<fieldset class="album-track" data-track="${escape(track.id)}">
        <legend>Bài ${track.trackNumber === undefined ? index + 1 : String(track.trackNumber).padStart(2, '0')} · Version đã khóa</legend>
        <div class="album-track-head"><label class="control-label">Tên bài<input data-field="title" required maxlength="160" value="${escape(track.title)}"></label>
        <span class="album-track-meta">${fixed(track.metrics?.lufs, ' LUFS')} · ${fixed(track.metrics?.truePeakDb, ' dBTP')}</span></div>
        <div class="album-actions">
        <button type="button" class="button quiet small" data-album-move="-1" aria-label="Đưa bài lên">↑</button>
        <button type="button" class="button quiet small" data-album-move="1" aria-label="Đưa bài xuống">↓</button>
        ${index < selected.tracks.length - 1 ? `<button type="button" class="button quiet small" data-transition-before="${escape(track.id)}">Nghe chuyển sang bài sau</button>` : ''}
        <a class="button quiet small" download="${escape(track.title)}.wav" href="${endpoints(`/tracks/${track.id}/audio`)}">Tải WAV đã khóa</a>
        <button type="button" class="button quiet small" data-album-remove>Bỏ khỏi danh sách</button></div>
        <div class="album-fields album-timing">${numeric(track, 'fadeIn', 'Fade vào')}${numeric(track, 'fadeOut', 'Fade ra')}${numeric(track, 'gap', 'Khoảng nghỉ sau bài')}${numeric(track, 'crossfade', 'Chồng với bài sau')}
        <label class="control-label">Loudness của bài<select data-field="targetLufs"><option value="">Giữ loudness</option>${[-23, -16, -14].map(level => `<option value="${level}" ${track.targetLufs === level ? 'selected' : ''}>${level} LUFS</option>`).join('')}</select></label></div>
      </fieldset>`).join('') || '<p>Thêm một version đã duyệt từ Nguồn nhạc.</p>'}</div>
      <button class="button primary">Lưu album</button></form>
      <details class="album-card"><summary>Lịch sử ghi chú nghe</summary><button class="button quiet" type="button" data-listening-history>Đọc ghi chú đã lưu</button>
        <div data-listening-result aria-live="polite"></div></details>
      <section class="album-card"><div class="album-input-action"><label class="control-label">Master đã duyệt<select data-album-source>${approved.map(source => `<option value="${escape(source.id)}">${escape(source.title)}</option>`).join('')}</select></label>
      <button class="button quiet" data-album-lock ${approved.length ? '' : 'disabled'}>Thêm bản đã khóa</button></div></section>
      <section class="album-card"><h2>Xuất album</h2><div class="album-fields">
      <label class="control-label">Phiên bản<select data-album-edition><option value="clean">Clean Master</option><option value="radio">Radio Edition</option></select></label>
      <label class="control-label">Định dạng<select data-album-format><option value="flac">FLAC 24-bit</option><option value="wav24">WAV 24-bit</option></select></label></div>
      <details class="album-options"><summary>Tùy chọn Radio Edition</summary><div class="album-fields">
      <label class="control-label">Loudness<select data-radio-level><option>-16</option><option>-14</option><option>-23</option></select></label>
      <label class="control-label">Trần dBTP<select data-radio-peak><option>-1.5</option><option>-1</option><option>-2</option></select></label>
      </div><label><input type="checkbox" data-radio-preset> Dùng preset EQ/dynamics đã lưu trong Chuỗi hiệu ứng</label></details>
      <div class="album-actions"><label><input type="checkbox" data-album-video> Video đầy đủ 1080p</label><label><input type="checkbox" data-album-preview> Preview MP4</label></div>
      <div class="album-fields album-video-fields">
      <label class="control-label">Preview từ (giây)<input type="number" min="0" step="0.01" value="0" data-album-preview-start></label>
      <label class="control-label">Preview đến (giây)<input type="number" min="0.5" step="0.01" value="15" data-album-preview-end></label><label class="control-label">Ảnh nền video<input type="file" accept="image/png,image/jpeg,image/webp" data-album-background></label>
      </div><button class="button primary" data-album-render ${selected.tracks.length && !selected.draftTracks?.length ? '' : 'disabled'}>Xuất album</button>
      <div data-album-result aria-live="polite"></div></section>`;
  }

  panel.onchange = async event => {
    if (!event.target.matches('[data-draft-source]')) return;
    const input = event.target;
    const id = input.value;
    const take = panel.querySelector('[data-draft-take]');
    const add = panel.querySelector('[data-draft-add]');
    take.disabled = true; add.disabled = true; take.replaceChildren();
    if (!id) return;
    try {
      const source = await api(`/api/sources/${id}`);
      if (!take.isConnected || input.value !== id) return;
      for (const item of source.takes.filter(item => !item.rejected)) {
        const option = document.createElement('option');
        option.value = item.id; option.textContent = item.name; take.append(option);
        for (const version of source.versions.filter(version => version.takeId === item.id)) {
          const choice = document.createElement('option');
          choice.value = `${item.id}/${version.id}`;
          choice.textContent = `${item.name} · Version: ${version.label}`;
          take.append(choice);
        }
      }
      take.disabled = add.disabled = take.options.length === 0;
    } catch (error) { toast(error.message); }
  };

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
    const draft = event.target.closest('[data-draft-add], [data-draft-remove]');
    if (draft) {
      const tracks = (selected.draftTracks ?? []).map(({ sourceId, takeId, versionId }) => ({ sourceId, takeId, versionId }));
      if (draft.hasAttribute('data-draft-remove')) tracks.splice(Number(draft.dataset.draftRemove), 1);
      else {
        const [takeId, versionId] = panel.querySelector('[data-draft-take]').value.split('/');
        tracks.push({ sourceId: panel.querySelector('[data-draft-source]').value, takeId, versionId });
      }
      draft.disabled = true;
      try { store(await send(endpoints('/draft'), { revision: selected.revision, tracks })); }
      catch (error) { toast(error.message); draft.disabled = false; }
      return;
    }
    if (event.target.closest('[data-listening-history]')) {
      const output = panel.querySelector('[data-listening-result]');
      try {
        const { notes, unreadable } = await api(endpoints('/listening-history'));
        if (!output.isConnected) return;
        output.innerHTML = `${unreadable ? `<p>${unreadable} tệp ghi chú cần kiểm tra.</p>` : ''}
          ${notes.length ? `<ul>${notes.map(({ context, assets, note, stale }) =>
            `<li><strong>Revision ${context.revision} · ${stale ? 'Cấu hình cũ' : 'Revision hiện tại'}</strong>
              <div>${escape((assets ?? []).map(asset => asset.title || asset.versionId || asset.takeId).join(' → '))}</div>
              <div>${context.mono ? 'Mono' : 'Stereo'} · ${context.matched ? 'Cân loudness' : 'Loudness gốc'}
              · gap/crossfade/fade ra/fade vào: ${escape((context.settings ?? []).join(' / '))} s</div>
              <p>${escape(note)}</p></li>`).join('')}</ul>` : '<p>Chưa có ghi chú đã lưu.</p>'}`;
      } catch (error) { if (output.isConnected) output.textContent = error.message; }
      return;
    }
    if (event.target.closest('[data-quality-profile]')) {
      const output = panel.querySelector('[data-quality-result]');
      const revision = selected.revision;
      try {
        const profile = await api(endpoints('/quality-profile'));
        if (!output.isConnected || revision !== profile.revision) return;
        const rows = [...profile.locked.map(row => ({ ...row, roster: 'Đã khóa' })),
          ...profile.draft.map(row => ({ ...row, roster: 'Nháp' }))];
        output.innerHTML = rows.length ? `<table><thead><tr><th>Bài / nguồn</th><th>Phạm vi</th><th>LUFS</th><th>LRA</th><th>Crest</th><th>Phổ</th></tr></thead><tbody>
          ${rows.map(row => `<tr><th scope="row">${escape(row.title)} · ${row.roster} · ${row.targetType === 'take' ? 'Take' : 'Version'} <small>${escape(row.targetId)}</small></th>
            <td>${row.coverage ? 'Toàn bài' : 'Chưa có báo cáo toàn bài'}</td><td>${fixed(row.metrics.lufs?.value, '')}</td><td>${fixed(row.metrics.lra?.value, ' LU')}</td>
            <td>${fixed(row.metrics.crestDb?.value, ' dB')}</td><td>${row.spectrum?.fractions?.map((ratio, index) =>
              `${row.spectrum.edgesHz[index]}–${row.spectrum.edgesHz[index + 1]} Hz: ${fixed(ratio * 100, '%')}`).join(' · ') ?? '—'}</td></tr>`).join('')}</tbody></table>`
          : '<p>Chưa có bài trong album.</p>';
      } catch (error) { if (output.isConnected) output.textContent = error.message; }
      return;
    }
    const preview = event.target.closest('[data-transition-before], [data-draft-preview]');
    if (preview) {
      const draftPreview = preview.hasAttribute('data-draft-preview');
      const tracks = draftPreview ? selected.draftTracks.map(track => ({
        gap: 0, crossfade: 0, fadeOut: 0, fadeIn: 0, ...track, id: track.versionId ?? track.takeId
      })) : selected.tracks;
      const index = draftPreview ? Number(preview.dataset.draftPreview)
        : tracks.findIndex(track => track.id === preview.dataset.transitionBefore);
      const before = tracks[index], after = tracks[index + 1];
      if (!before || !after) return;
      const albumId = selected.id, revision = selected.revision;
      const job = await performJob('album-transition', { endpoint: endpoints('/transition'), revision,
        roster: draftPreview ? 'draft' : 'locked', beforeId: before.id, afterId: after.id });
      if (job?.state === 'done' && isActive()) openTransitionPreview({ ...job.result, albumId, before, after, escape });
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
        if (locked.reconciliationRequired) toast('Album đã cập nhật. Kiểm tra nhật ký trước khi thao tác tiếp.');
      } else {
        const format = panel.querySelector('[data-album-format]').value;
        const edition = panel.querySelector('[data-album-edition]').value;
        const video = panel.querySelector('[data-album-video]').checked;
        let radio;
        if (edition === 'radio') {
          radio = { targetLufs: Number(panel.querySelector('[data-radio-level]').value), truePeak: Number(panel.querySelector('[data-radio-peak]').value) };
          if (panel.querySelector('[data-radio-preset]').checked) {
            radio.steps = JSON.parse(localStorage.getItem(effectPresetKey) || 'null');
            if (!Array.isArray(radio.steps) || !radio.steps.length) throw new Error('Lưu preset EQ/dynamics trước khi xuất Radio Edition.');
          }
        }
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
          job = await performJob('album-render', { endpoint: endpoints('/render'), revision: album.revision, edition, format, radio, video, videoPreview, backgroundAssetId: cover?.id });
        } finally {
          if (cover) await api(`/api/media/${cover.id}`, { method: 'DELETE' }).catch(() => {});
        }
        if (job?.state !== 'done' || !isActive()) return;
        const { report, audioUrl, reportUrl, videoUrl, videoPreviewUrl, extension } = job.result;
        panel.querySelector('[data-album-result]').innerHTML = `<h2>${edition === 'radio' ? 'Radio Edition · Bản nghe thử' : 'Clean Master'}</h2>
          <p>${fixed(report.qc.lufs, ' LUFS')} · ${fixed(report.qc.truePeakDb, ' dBTP')} · ${time(report.qc.duration)}</p>
          ${report.radio && report.radio.validation !== 'TECHNICAL_PASS'
            ? '<p role="status">QC Radio Edition chưa đạt mục tiêu ở ít nhất một phép đo. Xem báo cáo trước khi duyệt.</p>' : ''}
          <audio controls preload="metadata" src="${escape(audioUrl)}"></audio>
          <p><a class="button quiet" download="${report.radio ? 'radio-audition' : 'album'}.${escape(extension)}" href="${escape(audioUrl)}">${report.radio ? 'Tải bản nghe thử' : 'Tải audio'}</a>
          <a class="button quiet" download="album-qc.json" href="${escape(reportUrl)}">Tải chapters và QC</a>
          ${report.radio?.validation === 'TECHNICAL_PASS' ? '<button type="button" class="button quiet" data-radio-approve>Duyệt Radio Edition</button>' : ''}
          ${!report.radio && report.delivery?.audio.validation === 'TECHNICAL_PASS' ? '<button type="button" class="button quiet" data-delivery-approve="audio">Duyệt Clean Master</button>' : ''}
          ${report.delivery?.video?.validation === 'TECHNICAL_PASS' ? '<button type="button" class="button quiet" data-delivery-approve="video">Duyệt MP4 đầy đủ</button>' : ''}
          ${videoUrl ? `<a class="button quiet" download="album.mp4" href="${escape(videoUrl)}">Tải MP4 đầy đủ</a>` : ''}
          ${videoPreviewUrl ? `<a class="button quiet" download="album-preview.mp4" href="${escape(videoPreviewUrl)}">Tải preview MP4</a>` : ''}</p>
          <ol>${report.chapters.map((item, index) => `<li><button class="button quiet small" data-chapter="${item.start}">${time(item.start)} · ${escape(item.title)}</button>${index ? `<button class="button quiet small" data-chapter="${item.start}" data-transition>Nghe chuyển đoạn</button>` : ''}</li>`).join('')}</ol>`;
        const approval = panel.querySelector('[data-radio-approve]');
        if (approval) approval.onclick = async () => {
          approval.disabled = true;
          try {
            const { finalUrl } = await send(`/api/jobs/${job.id}/album/approve`, { confirm: true });
            approval.outerHTML = `<a class="button quiet" href="${escape(finalUrl)}">Tải Radio Edition đã duyệt</a>`;
          } catch (error) { toast(error.message); approval.disabled = false; }
        };
        for (const button of panel.querySelectorAll('[data-delivery-approve]')) {
          button.onclick = async () => {
            const kind = button.dataset.deliveryApprove;
            button.disabled = true;
            try {
              const { finalUrl } = await send(`/api/jobs/${job.id}/album/approve`, { confirm: true, kind });
              button.outerHTML = `<a class="button quiet" href="${escape(finalUrl)}" download>Tải ${kind === 'video' ? 'MP4' : 'Clean Master'} đã duyệt</a>`;
            } catch (error) { toast(error.message); button.disabled = false; }
          };
        }
      }
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  };
  render();
}
