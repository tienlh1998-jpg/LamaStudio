export function openTransitionPreview({ clips, albumId, revision, before, after, escape }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal';
  dialog.innerHTML = `<header><h2>Nghe chuyển bài</h2></header>
    <p>${escape(clips[0].title)} → ${escape(clips[1].title)}</p>
    <label class="control-label">Khoảng nghỉ thêm (s)<input data-gap type="number" min="0" max="30" step="0.01" value="${before.gap}"></label>
    <label class="control-label">Crossfade thử (s)<input data-overlap type="number" min="0" max="24" step="0.01" value="${before.crossfade}"></label>
    <label class="control-label">Fade ra (s)<input data-out type="number" min="0" max="24" step="0.01" value="${before.fadeOut}"></label>
    <label class="control-label">Fade vào (s)<input data-in type="number" min="0" max="24" step="0.01" value="${after.fadeIn}"></label>
    <label><input type="checkbox" data-match> Cân loudness khi nghe</label>
    <label><input type="checkbox" data-mono> Mono</label>
    <label class="control-label">Ghi chú cho thiết lập hiện tại<textarea data-note rows="3"></textarea></label>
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
  const noteKey = () => JSON.stringify(['lama-transition', albumId, revision, ...clips.map(clip => clip.trackId), ...settings()]);
  function restoreNote() {
    try { field('note').value = localStorage.getItem(noteKey()) ?? ''; }
    catch { field('note').value = ''; }
  }
  restoreNote();
  field('note').oninput = () => {
    try { localStorage.setItem(noteKey(), field('note').value); }
    catch { field('status').textContent = 'Không lưu được ghi chú trong trình duyệt.'; }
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
  field('mono').onchange = route;
  field('match').onchange = () => {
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
