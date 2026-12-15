export async function api(path, options = {}) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || `Lỗi dịch vụ local (${response.status}).`), { status: response.status, current: result.current });
  return result;
}

export async function uploadMedia(file, { temporary = false } = {}) {
  const types = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac', ogg: 'audio/ogg', aac: 'audio/aac', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };
  return api('/api/media', { method: 'POST', headers: { 'Content-Type': file.type || types[file.name?.split('.').at(-1).toLowerCase()] || 'audio/mpeg', 'X-File-Name': encodeURIComponent(file.name || 'audio.wav'), ...(temporary ? { 'X-Luma-Temporary': 'true' } : {}) }, body: file });
}

export function progressDialog(title) {
  const dialog = document.createElement('dialog'); dialog.className = 'modal job-dialog';
  dialog.innerHTML = '<div class="eyebrow">MINH ÂM STUDIO · LOCAL ENGINE</div><h2></h2><p class="job-message" role="status">Đang chuẩn bị…</p><progress max="100" value="0"></progress><div class="job-progress-label">0%</div><p class="job-elapsed muted small-text">Đã chạy 0 giây</p><p class="muted small-text">Xử lý trên máy này. Bạn có thể hủy tác vụ bất cứ lúc nào.</p><footer><button class="button quiet" id="cancel-job">Hủy tác vụ</button></footer>';
  dialog.querySelector('h2').textContent = title; document.body.append(dialog); dialog.showModal();
  dialog.addEventListener('cancel', event => event.preventDefault());
  return dialog;
}

export async function performJob(type, payload, onComplete) {
  const title = payload.title || (type === 'align' ? 'Đang căn thời gian từng từ' : type === 'export' ? 'Đang xuất video MP4' : 'Đang xử lý âm thanh');
  const dialog = progressDialog(title);
  let id; let cancelRequested = false; const startedAt = Date.now();
  const cancel = dialog.querySelector('#cancel-job');
  cancel.onclick = async () => {
    cancelRequested = true; cancel.disabled = true; cancel.textContent = 'Đang hủy…';
    if (id) await api(`/api/jobs/${id}/cancel`, { method: 'POST' }).catch(() => {});
  };
  try {
    let job = await api(payload.endpoint || `/api/${type}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    id = job.id;
    if (cancelRequested) await api(`/api/jobs/${id}/cancel`, { method: 'POST' });
    while (job.state === 'running') {
      const progressBar = dialog.querySelector('progress');
      if (job.indeterminate) progressBar.removeAttribute('value'); else progressBar.value = job.progress;
      dialog.querySelector('.job-progress-label').textContent = job.indeterminate ? 'Đang xử lý…' : `${job.progress}%`;
      dialog.querySelector('.job-elapsed').textContent = `Đã chạy ${Math.floor((Date.now() - startedAt) / 1000)} giây`;
      dialog.querySelector('.job-message').textContent = job.message;
      await new Promise(resolve => setTimeout(resolve, 800));
      job = await api(`/api/jobs/${id}`);
    }
    if (!['done', 'cancelled'].includes(job.state)) throw new Error(job.error || job.message || 'Tác vụ cần được đối soát.');
    dialog.querySelector('progress').value = 100;
    dialog.querySelector('.job-progress-label').textContent = '100%';
    if (job.state === 'done') await onComplete?.(job);
    dialog.close(); dialog.remove();
    return job;
  } catch (error) {
    dialog.querySelector('.job-message').textContent = error.message;
    dialog.querySelector('h2').textContent = 'Tác vụ chưa hoàn tất';
    cancel.disabled = false; cancel.textContent = 'Đóng'; cancel.onclick = () => { dialog.close(); dialog.remove(); };
    return null;
  }
}
