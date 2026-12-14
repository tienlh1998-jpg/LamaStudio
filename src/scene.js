import { fonts, lyricAnimations, overlayAnimations, backgroundSlideTimeline } from './store.js';
import { drawVisualizer } from './audio-engine.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
const easeOut = value => 1 - Math.pow(1 - Math.max(0, Math.min(1, value)), 3);

function backgroundFilter(style) {
  const brightness = clamp(style.backgroundBrightness, 50, 150);
  const contrast = clamp(style.backgroundContrast, 50, 150);
  const saturation = clamp(style.backgroundSaturation, 0, 200);
  const blur = clamp(style.backgroundBlur, 0, 12);
  return `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%) blur(${blur}px)`;
}

function backgroundMotion(style, animation, progress, seconds) {
  const amount = clamp(style.backgroundScale, 100, 160) / 100;
  const eased = easeOut(clamp(progress, 0, 1));
  let scale = amount; let x = 0; let y = 0;
  if (animation === 'kenburnsIn') scale *= 1 + .12 * eased;
  else if (animation === 'kenburnsOut') scale *= 1.12 - .12 * eased;
  else if (animation === 'panLeft') { scale *= 1.14; x = 3 - 6 * eased; }
  else if (animation === 'panRight') { scale *= 1.14; x = -3 + 6 * eased; }
  else if (animation === 'panUp') { scale *= 1.14; y = 3 - 6 * eased; }
  else if (animation === 'float') { scale *= 1.03; x = Math.sin(seconds * .45) * 1.2; y = Math.cos(seconds * .35) * 1.2; }
  else if (animation === 'drift') { scale *= 1.05; x = Math.sin(seconds * .22) * 2.2; y = Math.cos(seconds * .17) * 1.4; }
  x += clamp(style.backgroundX, -50, 50);
  y += clamp(style.backgroundY, -50, 50);
  return `translate(${x}%, ${y}%) scale(${scale})`;
}

function applyBackgroundMedia(media, style, animation, progress, seconds) {
  if (!media) return;
  media.style.objectFit = style.backgroundFit === 'contain' ? 'contain' : 'cover';
  media.style.objectPosition = 'center';
  media.style.transform = backgroundMotion(style, animation, progress, seconds);
  media.style.filter = backgroundFilter(style);
  media.style.transformOrigin = 'center';
}

function setImageSource(image, source) {
  if (!source) { if (image.getAttribute('src')) image.removeAttribute('src'); image.style.display = 'none'; return; }
  if (image.getAttribute('src') !== source) image.src = source;
  image.style.display = 'block';
}

export function syncBackgroundFrame(stage, project, seconds, options = {}) {
  const landscape = stage.querySelector('.landscape'); if (!landscape) return;
  const video = landscape.querySelector('#background-video');
  const layers = [...landscape.querySelectorAll('.background-image')];
  const style = project.style || {};
  const slides = backgroundSlideTimeline(project);
  if (slides.length) {
    landscape.classList.add('custom-image'); landscape.classList.remove('custom-video');
    if (video) { video.style.display = 'none'; video.style.transform = ''; video.style.filter = ''; }
    const current = [...slides].reverse().find(slide => slide.start <= seconds) || slides[0];
    const previous = current.index > 0 && style.backgroundTransition !== 'cut' && seconds - current.start < clamp(style.backgroundTransitionDuration, .2, 2) ? slides[current.index - 1] : null;
    const transitionDuration = clamp(style.backgroundTransitionDuration, .2, 2);
    const mix = previous ? clamp((seconds - current.start) / transitionDuration, 0, 1) : 1;
    for (const layer of layers) { layer.style.opacity = '0'; layer.style.display = 'none'; layer.style.zIndex = '1'; }
    const currentLayer = layers[current.index % 2];
    const previousLayer = previous ? layers[(current.index + 1) % 2] : null;
    if (currentLayer) {
      setImageSource(currentLayer, options.slideUrls?.[current.index] || `/api/media/${current.asset}`);
      currentLayer.style.display = 'block'; currentLayer.style.zIndex = '2'; currentLayer.style.opacity = String(mix);
      applyBackgroundMedia(currentLayer, style, style.backgroundAnimation, (seconds - current.start) / Math.max(.1, current.end - current.start), seconds);
    }
    if (previousLayer && previous) {
      setImageSource(previousLayer, options.slideUrls?.[previous.index] || `/api/media/${previous.asset}`);
      previousLayer.style.display = 'block'; previousLayer.style.zIndex = '1'; previousLayer.style.opacity = String(1 - mix);
      applyBackgroundMedia(previousLayer, style, style.backgroundAnimation, (seconds - previous.start) / Math.max(.1, previous.end - previous.start), seconds);
    }
    return;
  }
  const image = layers[0];
  if ((project.backgroundAsset || options.backgroundUrl) && project.backgroundType === 'video') {
    landscape.classList.remove('custom-image'); landscape.classList.add('custom-video');
    for (const layer of layers) { layer.style.display = 'none'; layer.style.opacity = '0'; }
    if (video) { video.style.display = 'block'; applyBackgroundMedia(video, style, 'none', 0, seconds); }
    return;
  }
  if (project.backgroundAsset || options.backgroundUrl) {
    landscape.classList.add('custom-image'); landscape.classList.remove('custom-video');
    if (video) { video.style.display = 'none'; video.style.transform = ''; video.style.filter = ''; }
    for (const layer of layers) { layer.style.display = 'none'; layer.style.opacity = '0'; }
    if (image) {
      setImageSource(image, options.backgroundUrl || `/api/media/${project.backgroundAsset}`);
      image.style.display = 'block'; image.style.zIndex = '1'; image.style.opacity = '1';
      applyBackgroundMedia(image, style, style.backgroundAnimation, seconds / Math.max(.1, project.duration), seconds);
    }
    return;
  }
  landscape.classList.remove('custom-image'); landscape.classList.remove('custom-video');
  for (const layer of layers) { layer.style.display = 'none'; layer.style.opacity = '0'; }
  if (video) { video.style.display = 'none'; video.style.transform = ''; video.style.filter = ''; }
}

export function applyLyricLayout(lyric, style) {
  const x = clamp(style.lyricOffsetX, -25, 25);
  const y = clamp(style.lyricOffsetY, -25, 25);
  lyric.style.left = `${7 + x}%`;
  lyric.style.right = `${7 - x}%`;
  if (style.position === 'top') { lyric.style.top = `${Math.max(1, 24 + y)}%`; lyric.style.bottom = 'auto'; }
  else if (style.position === 'center') { lyric.style.top = `${clamp(50 + y, 5, 95)}%`; lyric.style.bottom = 'auto'; }
  else { lyric.style.bottom = `${Math.max(1, 16 - y)}%`; lyric.style.top = 'auto'; }
  lyric.style.transform = style.position === 'center' ? 'translateY(-50%)' : '';
}

function animateLyric(element, project, seconds, line) {
  const style = project.style;
  const baseOpacity = clamp(style.opacity, 0, 100) / 100;
  const baseTransform = style.position === 'center' ? 'translateY(-50%)' : '';
  const baseShadow = style.glow ? `0 0 25px ${style.accent}, 0 2px 12px #000` : '0 2px 15px #0009';
  const words = project.mode === 'karaoke' && line.words?.length ? line.words : null;
  let animation = lyricAnimations.includes(style.lyricAnimation) ? style.lyricAnimation : 'none';
  const wordAnimation = Boolean(words && ['karaokePop', 'wordRise', 'wave'].includes(animation));

  if (!wordAnimation) {
    for (const span of element.querySelectorAll('.karaoke-word')) span.style.transform = '';
  }
  if (wordAnimation) {
    element.querySelectorAll('.karaoke-word').forEach((span, index) => {
      const word = words[index]; if (!word) { span.style.transform = ''; return; }
      if (animation === 'wave') { span.style.transform = `translateY(${Math.sin((seconds - word.start) * 4.5 + index * .55) * 2.2}px)`; return; }
      const age = seconds - word.start;
      if (age < 0) { span.style.transform = ''; return; }
      const progress = easeOut(Math.min(1, age / (animation === 'wordRise' ? .35 : .3)));
      span.style.transform = animation === 'karaokePop'
        ? `translateY(${(1 - progress) * 7}px) scale(${.92 + .08 * progress})`
        : `translateY(${(1 - progress) * 10}px)`;
    });
    element.style.transform = baseTransform;
    element.style.opacity = String(baseOpacity);
    element.style.filter = 'none';
    element.style.clipPath = 'none';
    element.style.textShadow = baseShadow;
    return;
  }

  if (animation === 'karaokePop' || animation === 'wordRise') animation = 'fade';
  const age = Math.max(0, seconds - line.start);
  const progress = Math.min(1, age / .5); const eased = easeOut(progress);
  let transform = ''; let opacity = 1; let filter = 'none'; let clipPath = 'none'; let shadow = baseShadow;
  if (animation === 'fade') opacity = eased;
  else if (animation === 'slideUp') { transform = `translateY(${(1 - eased) * 16}px)`; opacity = eased; }
  else if (animation === 'slideDown') { transform = `translateY(${(1 - eased) * -16}px)`; opacity = eased; }
  else if (animation === 'zoom') { transform = `scale(${.9 + .1 * eased})`; opacity = eased; }
  else if (animation === 'blur') { filter = `blur(${(1 - eased) * 8}px)`; opacity = eased; }
  else if (animation === 'typewriter') {
    const duration = Math.max(.7, Math.min(2.4, line.text.length * .035));
    clipPath = `inset(0 ${(1 - Math.min(1, age / duration)) * 100}% 0 0)`;
  } else if (animation === 'wave') transform = `translateY(${Math.sin(age * 3) * 2.5}px)`;
  else if (animation === 'pulse') transform = `scale(${1 + Math.sin(age * 3.2) * .012})`;
  else if (animation === 'glow') shadow = `0 0 ${18 + Math.sin(age * 4) * 10}px ${style.accent}, 0 2px 12px #000`;

  element.style.transform = [baseTransform, transform].filter(Boolean).join(' ');
  element.style.opacity = String(baseOpacity * opacity);
  element.style.filter = filter;
  element.style.clipPath = clipPath;
  element.style.textShadow = shadow;
}

export function updateLyric(element, project, seconds) {
  const line = project.lines.find(item => item.start <= seconds && item.end > seconds);
  if (!line) { element.replaceChildren(); return; }
  if (project.mode !== 'karaoke' || !line.words?.length) {
    element.textContent = line.text;
  } else {
    if (element.dataset.lineId !== line.id || element.querySelectorAll('.karaoke-word').length !== line.words.length) {
      element.replaceChildren(); element.dataset.lineId = line.id;
      for (const [index, word] of line.words.entries()) {
        if (index) element.append(document.createTextNode(' '));
        const span = document.createElement('span'); span.className = 'karaoke-word'; span.textContent = word.text; element.append(span);
      }
    }
    element.querySelectorAll('.karaoke-word').forEach((span, index) => {
      const word = line.words[index]; const progress = Math.max(0, Math.min(1, (seconds - word.start) / (word.end - word.start)));
      span.textContent = word.text;
      span.style.backgroundImage = `linear-gradient(90deg, ${project.style.accent} ${progress * 100}%, ${project.style.color} ${progress * 100}%)`;
    });
  }
  animateLyric(element, project, seconds, line);
}

export function syncOverlay(stage, project, seconds) {
  const element = stage.querySelector('.stage-overlay'); if (!element) return;
  const overlay = project.overlay || {};
  const type = ['none', 'text', 'image'].includes(overlay.type) ? overlay.type : 'none';
  element.dataset.type = type;
  element.style.left = `${overlay.x ?? 50}%`; element.style.top = `${overlay.y ?? 50}%`;
  element.style.width = `${overlay.width ?? 40}%`;
  element.style.textAlign = ['left', 'center', 'right'].includes(overlay.textAlign) ? overlay.textAlign : 'center';
  const image = element.querySelector('img'); const text = element.querySelector('span');
  if (!image || !text) return;
  if (type === 'none') { element.hidden = true; image.hidden = true; text.hidden = true; image.removeAttribute('src'); return; }
  const active = seconds >= overlay.start && seconds < overlay.end;
  element.hidden = !active;
  if (!active) return;
  if (type === 'image') {
    text.hidden = true; image.hidden = false;
    const source = overlay.asset ? `/api/media/${overlay.asset}` : '';
    if (source && image.getAttribute('src') !== source) image.src = source;
    if (!source) { image.removeAttribute('src'); element.hidden = true; return; }
    animateOverlay(element, overlay, seconds, image, true, project.style?.accent);
  } else {
    image.hidden = true; image.removeAttribute('src'); text.hidden = false;
    text.textContent = overlay.text || '';
    text.style.fontSize = `clamp(10px, ${Math.max(10, Math.min(96, overlay.fontSize || 36)) / 12}cqw, 120px)`;
    text.style.color = overlay.color || '#ffffff';
    text.style.fontFamily = fonts.includes(overlay.fontFamily) ? `"${overlay.fontFamily}", sans-serif` : 'sans-serif';
    text.style.fontWeight = String([400, 500, 600, 700, 800].includes(Number(overlay.fontWeight)) ? overlay.fontWeight : 600);
    text.style.letterSpacing = `${Math.max(0, Math.min(10, Number(overlay.letterSpacing) || 0))}px`;
    text.style.lineHeight = String(Math.max(1, Math.min(2, Number(overlay.lineHeight) || 1.3)));
    text.style.textAlign = ['left', 'center', 'right'].includes(overlay.textAlign) ? overlay.textAlign : 'center';
    if (!text.textContent.trim()) element.hidden = true;
    animateOverlay(element, overlay, seconds, text, false, project.style?.accent);
  }
}

function animateOverlay(element, overlay, seconds, target, isImage, accent = '#9de5c7') {
  let animation = overlayAnimations.includes(overlay.animation) ? overlay.animation : 'none';
  if (isImage && animation === 'typewriter') animation = 'fade';
  const age = Math.max(0, seconds - overlay.start);
  const progress = easeOut(Math.min(1, age / .55));
  let transform = ''; let opacity = 1; let filter = 'none'; let clipPath = 'none';
  let shadow = null;
  if (animation === 'fade') opacity = progress;
  else if (animation === 'slideUp') { transform = `translateY(${(1 - progress) * 16}px)`; opacity = progress; }
  else if (animation === 'slideDown') { transform = `translateY(${(1 - progress) * -16}px)`; opacity = progress; }
  else if (animation === 'zoom') { transform = `scale(${.9 + .1 * progress})`; opacity = progress; }
  else if (animation === 'blur') { filter = `blur(${(1 - progress) * 8}px)`; opacity = progress; }
  else if (animation === 'typewriter') {
    const duration = Math.max(.7, Math.min(2.4, String(overlay.text || '').length * .035));
    clipPath = `inset(0 ${(1 - Math.min(1, age / duration)) * 100}% 0 0)`;
  } else if (animation === 'pulse') transform = `scale(${1 + Math.sin(age * 3.2) * .012})`;
  else if (animation === 'float') transform = `translateY(${Math.sin(age * 1.8) * 4}px)`;
  else if (animation === 'glow') shadow = `0 0 ${18 + Math.sin(age * 4) * 10}px ${accent}, 0 2px 12px #000`;
  target.style.transform = transform;
  target.style.filter = filter;
  target.style.clipPath = clipPath;
  if (isImage) target.style.textShadow = 'none';
  else target.style.textShadow = shadow || '0 2px 18px #0009';
  const baseOpacity = Number.isFinite(Number(overlay.opacity)) ? Math.max(0, Math.min(100, Number(overlay.opacity))) : 100;
  element.style.opacity = String(baseOpacity / 100 * opacity);
}

export function applySceneStyle(stage, project) {
  const style = project.style; const settings = project.visualizer; const lyric = stage.querySelector('.preview-lyric');
  stage.className = `stage ${project.template}`; stage.dataset.ratio = project.aspectRatio;
  stage.style.setProperty('--accent', style.accent); stage.style.setProperty('--lyric-color', style.color);
  stage.style.setProperty('--project-font', fonts.includes(style.fontFamily) ? `"${style.fontFamily}"` : '"Segoe UI"');
  lyric.style.fontFamily = fonts.includes(style.fontFamily) ? `"${style.fontFamily}", sans-serif` : 'sans-serif';
  lyric.style.fontSize = `clamp(14px, ${Math.max(20, Math.min(76, style.fontSize)) / 12}cqw, 76px)`;
  lyric.style.opacity = Math.max(0, Math.min(100, style.opacity)) / 100;
  lyric.style.textTransform = style.uppercase ? 'uppercase' : 'none'; lyric.dataset.position = style.position;
  lyric.style.textShadow = style.glow ? `0 0 25px ${style.accent}, 0 2px 12px #000` : '0 2px 15px #0009';
  applyLyricLayout(lyric, style);
  const songInfo = stage.querySelector('.stage-song'); if (songInfo) songInfo.hidden = project.showSongInfo === false;
  const watermark = stage.querySelector('.stage-watermark');
  if (watermark) { watermark.hidden = project.showWatermark === false; watermark.textContent = project.watermarkText || 'Minh Âm M.I'; }
  syncOverlay(stage, project, project.overlay?.start ?? 0);
  stage.querySelector('#background-shade').style.background = `rgba(0,0,0,${Math.max(0, Math.min(90, style.backgroundDim)) / 100})`;
  const visualizer = stage.querySelector('.visualizer');
  visualizer.style.display = style.visualizer ? 'block' : 'none';
  const circular = ['ring', 'multiRing', 'radial', 'circularBars', 'spiral'].includes(settings.type);
  visualizer.style.width = circular ? `${settings.height}cqw` : `${settings.size}%`;
  visualizer.style.height = circular ? `${settings.height}cqw` : `${settings.height}%`;
  visualizer.style.left = `${settings.x}%`; visualizer.style.top = `${settings.y}%`;
  const canvas = visualizer.querySelector('canvas'); canvas.width = circular ? 700 : 1000; canvas.height = circular ? 700 : 320;
}

export function createScene(project, backgroundUrl = '') {
  const stage = document.createElement('div');
  stage.innerHTML = '<div class="landscape"><video id="background-video" muted loop playsinline preload="auto"></video><img class="background-image" data-layer="a" alt=""><img class="background-image" data-layer="b" alt=""><div class="sun"></div><div class="mountain mountain-back"></div><div class="mountain mountain-front"></div><div class="landscape-grain"></div></div><div id="background-shade"></div><div class="stage-song"><span>NOW PLAYING</span><strong></strong><small></small></div><div class="preview-lyric"></div><div class="visualizer"><canvas></canvas></div><div class="stage-overlay" hidden><img alt=""><span></span></div><div class="stage-watermark">Minh Âm M.I</div>';
  stage.querySelector('.stage-song strong').textContent = project.title;
  stage.querySelector('.stage-song small').textContent = project.artist;
  const landscape = stage.querySelector('.landscape');
  const video = stage.querySelector('#background-video');
  if (backgroundUrl && project.backgroundType === 'video') {
    video.src = backgroundUrl; video.muted = true; video.loop = true; video.load(); video.style.display = 'block'; landscape.classList.add('custom-video');
  }
  applySceneStyle(stage, project);
  syncBackgroundFrame(stage, project, 0, { backgroundUrl });
  return stage;
}

export function renderSceneFrame(stage, project, seconds, spectrum) {
  syncBackgroundFrame(stage, project, seconds);
  updateLyric(stage.querySelector('.preview-lyric'), project, seconds);
  syncOverlay(stage, project, seconds);
  drawVisualizer(stage.querySelector('canvas'), project.visualizer, spectrum, seconds, project.style.visualizer);
}
