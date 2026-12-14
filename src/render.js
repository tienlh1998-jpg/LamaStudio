import { createScene, renderSceneFrame } from './scene.js';

let project; let stage;
window.prepareRender = async value => {
  project = value;
  stage = createScene(project, project.backgroundAsset ? `/api/media/${project.backgroundAsset}` : '');
  document.body.replaceChildren(stage);
  await document.fonts.ready;
  const preloadUrls = [
    ...(project.backgroundSlides || []).map(slide => slide.asset ? `/api/media/${slide.asset}` : ''),
    project.overlay?.asset ? `/api/media/${project.overlay.asset}` : ''
  ].filter(Boolean);
  await Promise.all([
    ...[...document.images].filter(image => image.getAttribute('src')).map(image => image.decode().catch(() => {})),
    ...preloadUrls.map(url => { const image = new Image(); image.src = url; return image.decode().catch(() => {}); })
  ]);
  if (project.backgroundAsset && project.backgroundType !== 'video' && !(project.backgroundSlides || []).length) {
    const image = new Image(); image.src = `/api/media/${project.backgroundAsset}`; await image.decode().catch(() => {});
  }
  if (project.backgroundAsset && project.backgroundType === 'video' && !(project.backgroundSlides || []).length) {
    const video = stage.querySelector('#background-video');
    video.muted = true; video.loop = true; video.playsInline = true; video.preload = 'auto';
    await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = () => reject(new Error('Không thể đọc video nền. Hãy thử MP4 H.264 hoặc WebM.')); if (video.readyState >= 1) resolve(); });
    await video.play().catch(() => {});
  }
};
window.renderFrame = async (seconds, spectrum) => {
  const video = project.backgroundType === 'video' && !(project.backgroundSlides || []).length ? stage.querySelector('#background-video') : null;
  if (video && Number.isFinite(video.duration) && video.duration > 0) {
    const target = ((seconds % video.duration) + video.duration) % video.duration;
    if (Math.abs(video.currentTime - target) > .015) {
      await new Promise(resolve => {
        const finish = () => { clearTimeout(timer); video.removeEventListener('seeked', finish); resolve(); };
        const timer = setTimeout(finish, 1500);
        video.addEventListener('seeked', finish, { once: true });
        video.currentTime = target;
      });
    }
    if (video.requestVideoFrameCallback) await new Promise(resolve => {
      const timer = setTimeout(() => { video.cancelVideoFrameCallback?.(handle); resolve(); }, 500);
      const handle = video.requestVideoFrameCallback(() => { clearTimeout(timer); resolve(); });
    });
  }
  renderSceneFrame(stage, project, seconds, spectrum);
};
window.rendererReady = true;
