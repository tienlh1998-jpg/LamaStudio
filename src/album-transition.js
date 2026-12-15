export function openTransitionPreview({ clips, albumId, revision, roster, before, after, escape }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal';
  dialog.innerHTML = `<header><h2>Nghe chuyển bài</h2></header>
    <p>${escape(clips[0].title)} → ${escape(clips[1].title)}</p>
    <p>${roster === 'draft' ? 'Nghe danh sách nháp.' : 'Nghe bản đã khóa.'} Mô phỏng khoảng nghỉ và fade. Gain mục tiêu và bộ giới hạn khi xuất album chưa được mô phỏng.</p>
    <label class="control-label">Khoảng nghỉ thêm (s)<input data-gap type="number" min="0" max="30" step="0.01" value="${before.gap}"></label>
    <label class="control-label">Crossfade thử (s)<input data-overlap type="number" min="0" max="24" step="0.01" value="${before.crossfade}"></label>
    <label class="control-label">Fade ra (s)<input data-out type="number" min="0" max="24" step="0.01" value="${before.fadeOut}"></label>
    <label class="control-label">Fade vào (s)<input data-in type="number" min="0" max="24" step="0.01" value="${after.fadeIn}"></label>
    <label><input type="checkbox" data-match> Cân loudness khi nghe</label>
    <label><input type="checkbox" data-mono> Mono</label>
    <label class="control-label">Ghi chú cho thiết lập hiện tại<textarea data-note rows="3"></textarea></label>
    <button type="button" data-save-note>Lưu ghi chú</button>
    <p data-status role="status"></p>
    <footer><button type="button" data-play>Phát</button><button type="button" data-stop>Dừng</button><button type="button" data-close>Đóng</button></footer>`;
  document.body.append(dialog);
  dialog.showModal();
  const field = name => dialog.querySelector(`[data-${name}]`);
  const playback = new AudioContext({ sampleRate: 48000 });
  const stereo = playback.createGain();
  const mono = playback.createGain();
  mono.channelCount = 1;
  mono.channelCountMode = 'explicit';
  mono.channelInterpretation = 'speakers';
  stereo.connect(playback.destination);
  mono.connect(playback.destination);
  mono.gain.value = 0;
  const settings = () => ['gap', 'overlap', 'out', 'in'].map(name => field(name).valueAsNumber);
  const noteContext = () => ({ revision, roster, beforeId: clips[0].trackId, afterId: clips[1].trackId,
    settings: settings(), mono: field('mono').checked, matched: field('match').checked });
  async function noteRequest(context) {
    const response = await fetch(`/api/albums/${albumId}/listening-note`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(context)
    });
    if (!response.ok) throw new Error('Không đọc hoặc lưu được ghi chú cho thiết lập này.');
    return response.json();
  }
  let noteLoad = 0;
  let lastNoteContext;
  async function restoreNote() {
    const context = noteContext();
    const key = JSON.stringify(context);
    if (key === lastNoteContext) return;
    lastNoteContext = key;
    const load = ++noteLoad;
    field('note').value = '';
    field('note').disabled = field('save-note').disabled = true;
    try {
      const { note } = await noteRequest(context);
      if (load !== noteLoad) return;
      field('note').value = note;
      field('note').disabled = field('save-note').disabled = false;
    } catch (error) {
      if (load === noteLoad) {
        lastNoteContext = undefined;
        field('status').textContent = error.message;
      }
    }
  }
  restoreNote();
  field('save-note').onclick = async () => {
    try {
      await noteRequest({ ...noteContext(), note: field('note').value });
      field('status').textContent = 'Đã lưu ghi chú album.';
    }
    catch (error) { field('status').textContent = error.message; }
  };
  let playing = [];
  let gains = [];
  let token = 0;
  let buffers;
  function stop() {
    token++;
    for (const player of playing) { try { player.stop(); } catch {} }
    playing = [];
    gains = [];
    field('play').disabled = false;
  }
  for (const name of ['gap', 'overlap', 'out', 'in']) field(name).onchange = () => { stop(); restoreNote(); };
  function route() {
    stereo.gain.setTargetAtTime(field('mono').checked ? 0 : 1, playback.currentTime, .008);
    mono.gain.setTargetAtTime(field('mono').checked ? 1 : 0, playback.currentTime, .008);
  }
  function gainFor(index) {
    if (!field('match').checked || !clips.every(clip => Number.isFinite(clip.lufs))) return 1;
    return 10 ** ((Math.min(...clips.map(clip => clip.lufs)) - clips[index].lufs) / 20);
  }
  field('mono').onchange = () => { route(); restoreNote(); };
  field('match').onchange = () => {
    restoreNote();
    for (const [index, gain] of gains.entries()) gain.gain.setTargetAtTime(gainFor(index), playback.currentTime, .008);
  };
  function envelope(node, start, duration, fadeIn, fadeOut) {
    node.gain.setValueAtTime(fadeIn ? 0 : 1, start);
    if (fadeIn) node.gain.linearRampToValueAtTime(1, start + fadeIn);
    if (fadeOut) {
      node.gain.setValueAtTime(1, start + duration - fadeOut);
      node.gain.linearRampToValueAtTime(0, start + duration);
    }
  }
  field('play').onclick = async () => {
    stop();
    const request = token;
    field('play').disabled = true;
    try {
      await playback.resume();
      buffers ??= await Promise.all(clips.map(async clip => {
        const response = await fetch(clip.url);
        if (!response.ok) throw new Error('Không đọc được đoạn nghe.');
        return playback.decodeAudioData(await response.arrayBuffer());
      }));
      if (request !== token) return;
      const [gap, overlap, fadeOut, fadeIn] = settings().map(seconds => Math.round(seconds * playback.sampleRate) / playback.sampleRate);
      if ([gap, overlap, fadeOut, fadeIn].some(value => !Number.isFinite(value) || value < 0 || value > 30)
        || (gap && overlap) || overlap >= Math.min(...buffers.map(buffer => buffer.duration))) {
        throw new Error('Chọn khoảng nghỉ hoặc crossfade ngắn hơn cả hai đoạn.');
      }
      const firstStart = playback.currentTime + .05;
      const secondStart = firstStart + buffers[0].duration + gap - overlap;
      for (const [index, buffer] of buffers.entries()) {
        const node = playback.createBufferSource();
        const fades = playback.createGain();
        const transition = playback.createGain();
        const level = playback.createGain();
        const start = index ? secondStart : firstStart;
        node.buffer = buffer;
        node.connect(fades).connect(transition).connect(level);
        level.connect(stereo); level.connect(mono);
        level.gain.value = gainFor(index);
        envelope(fades, start, buffer.duration, index ? Math.min(fadeIn, buffer.duration) : 0,
          index ? 0 : Math.min(fadeOut, buffer.duration));
        envelope(transition, start, buffer.duration, index ? overlap : 0, index ? 0 : overlap);
        node.start(start);
        if (index === 1) node.onended = () => { if (request === token) stop(); };
        playing.push(node); gains.push(level);
      }
      field('status').textContent = 'Đang nghe thử. Thiết lập album chưa thay đổi.';
    } catch (error) {
      if (request === token) { field('status').textContent = error.message; stop(); }
    }
  };
  field('stop').onclick = stop;
  field('close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { stop(); playback.close().catch(() => {}); dialog.remove(); }, { once: true });
}
