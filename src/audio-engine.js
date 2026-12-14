let demoUrl;

export function getDemoAudio() {
  if (demoUrl) return demoUrl;
  const rate = 16000;
  const duration = 64;
  const samples = rate * duration;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => [...text].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); write(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, samples * 2, true);
  const chords = [[130.81, 164.81, 196], [110, 130.81, 164.81], [87.31, 110, 130.81], [98, 123.47, 146.83]];
  for (let index = 0; index < samples; index++) {
    const seconds = index / rate;
    const chord = chords[Math.floor(seconds / 4) % 4];
    const beat = seconds % .5;
    const note = chord[Math.floor(seconds * 4) % 3] * 4;
    const pluck = Math.sin(2 * Math.PI * note * seconds) * Math.exp(-(seconds % .25) * 16) * .12;
    const pad = chord.reduce((sum, frequency) => sum + Math.sin(2 * Math.PI * frequency * seconds) * .045, 0) * (.7 + .3 * Math.sin(seconds * 2));
    const kick = Math.sin(2 * Math.PI * (48 * beat + 3 * (1 - Math.exp(-beat * 24)))) * Math.exp(-beat * 22) * .12;
    const fade = Math.min(1, seconds / 2, (duration - seconds) / 3);
    view.setInt16(44 + index * 2, Math.round((pad + pluck + kick) * fade * 28000), true);
  }
  demoUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
  return demoUrl;
}

export class AudioEngine {
  constructor(audio, backgroundAudio = null) {
    this.audio = audio; this.backgroundAudio = backgroundAudio; this.context = null; this.analyser = null; this.master = null;
    this.gains = {}; this.trackGains = { audio: 1, background: 0 }; this.volume = 1;
    this.peaks = null; this.waveformPeaks = null; this.loadGeneration = 0;
  }
  async resume() {
    if (!this.context) {
      this.context = new AudioContext();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = .8;
      this.master = this.context.createGain(); this.master.gain.value = this.volume;
      for (const [key, element] of [['audio', this.audio], ['background', this.backgroundAudio]]) {
        if (!element) continue;
        const source = this.context.createMediaElementSource(element);
        const gain = this.context.createGain(); gain.gain.value = this.trackGains[key];
        source.connect(gain); gain.connect(this.analyser); this.gains[key] = gain;
      }
      this.analyser.connect(this.master); this.master.connect(this.context.destination);
      this.spectrum = new Uint8Array(this.analyser.frequencyBinCount);
    }
    if (this.context.state !== 'running') await this.context.resume();
  }
  setTrackGains(gains) {
    this.trackGains = gains;
    for (const [key, gain] of Object.entries(this.gains)) {
      gain.gain.setTargetAtTime(gains[key], this.context.currentTime, .015);
    }
  }
  setVolume(value) {
    this.volume = Math.max(0, Math.min(1, Number(value) || 0));
    if (this.master && this.context) this.master.gain.setTargetAtTime(this.volume, this.context.currentTime, .015);
  }
  frequencies() {
    if (!this.analyser) return null;
    this.analyser.getByteFrequencyData(this.spectrum);
    return this.spectrum;
  }
  async waveform(blob) {
    const generation = ++this.loadGeneration;
    const context = new AudioContext();
    try {
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      if (generation !== this.loadGeneration) return;
      const channel = decoded.getChannelData(0);
      const step = Math.max(1, Math.floor(channel.length / 145));
      this.peaks = Array.from({ length: 145 }, (_, index) => {
        let peak = 0;
        for (let offset = index * step; offset < Math.min((index + 1) * step, channel.length); offset += 16) peak = Math.max(peak, Math.abs(channel[offset]));
        return peak;
      });
      const count = Math.max(145, Math.min(120000, Math.ceil(decoded.duration * 200))); const detailed = new Float32Array(count);
      for (let index = 0; index < count; index++) {
        const start = Math.floor(index * channel.length / count); const end = Math.floor((index + 1) * channel.length / count);
        let peak = 0; for (let offset = start; offset < end; offset += 4) peak = Math.max(peak, Math.abs(channel[offset]));
        detailed[index] = peak;
      }
      this.waveformPeaks = detailed;
      return this.peaks;
    } finally { await context.close(); }
  }
  reset() { this.loadGeneration++; this.peaks = null; this.waveformPeaks = null; }
}

export function drawVisualizer(canvas, settings, spectrum, currentTime, enabled) {
  const context = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  context.clearRect(0, 0, width, height);
  if (!enabled || currentTime < settings.start || currentTime >= settings.end) return;
  const count = Math.round(settings.count);
  const values = Array.from({ length: count }, (_, index) => {
    const fraction = (index + .5) / count;
    const bin = Math.min((spectrum?.length || 1) - 1, Math.floor(Math.pow(fraction, 1.7) * (spectrum?.length || 1) * .88));
    return spectrum ? Math.pow(Math.max(0, spectrum[bin] / 255), .72) : .035;
  });
  const circular = ['ring', 'multiRing', 'radial'].includes(settings.type);
  const centerX = width / 2; const centerY = height / 2; const minSide = Math.min(width, height);
  const colorAt = fraction => {
    const point = Math.max(0, Math.min(1, fraction));
    const palette = settings.colorMode || 'single';
    if (palette === 'single') return settings.color;
    const [start, span, saturation, lightness] = {
      rainbow: [0, 360, 88, 60], sunset: [8, 52, 92, 62], ocean: [178, 58, 84, 60], aurora: [275, 115, 88, 65]
    }[palette] || [0, 360, 88, 60];
    return `hsl(${Math.round((start + point * span) % 360)} ${saturation}% ${Math.round(lightness - point * 5)}%)`;
  };
  const gradient = (x1, y1, x2, y2) => {
    const result = context.createLinearGradient(x1, y1, x2, y2);
    for (let index = 0; index <= 4; index++) result.addColorStop(index / 4, colorAt(index / 4));
    return result;
  };
  context.globalAlpha = settings.opacity / 100;
  context.shadowBlur = settings.glow ? (settings.type === 'particles' ? 24 : 16) : 0;
  context.shadowColor = settings.color;
  context.lineCap = 'round';

  if (settings.type === 'multiRing') {
    const radii = [minSide * .15, minSide * .27, minSide * .39];
    const bandStep = Math.max(1, Math.floor(count / radii.length));
    radii.forEach((radius, band) => {
      const length = minSide * (band === 0 ? .11 : band === 1 ? .09 : .07);
      const step = Math.PI * 2 / count;
      for (let index = 0; index < count; index++) {
        const value = values[(index + band * bandStep) % count];
        const angle = index * step - Math.PI / 2 + band * .035;
        const inner = radius + value * length * .18;
        const outer = radius + length * (.18 + value * .82);
        context.strokeStyle = colorAt((index / count + band * .22) % 1);
        context.globalAlpha = (settings.opacity / 100) * (.5 + value * .5);
        context.lineWidth = band === 0 ? 2.7 : 2.1;
        context.beginPath(); context.moveTo(centerX + Math.cos(angle) * inner, centerY + Math.sin(angle) * inner);
        context.lineTo(centerX + Math.cos(angle) * outer, centerY + Math.sin(angle) * outer); context.stroke();
      }
    });
    context.globalAlpha = settings.opacity / 100 * .7; context.fillStyle = colorAt(.5);
    for (let index = 0; index < count; index += 3) {
      const angle = index / count * Math.PI * 2 - Math.PI / 2; const radius = minSide * .46;
      context.beginPath(); context.arc(centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius, 1.5 + values[index] * 2, 0, Math.PI * 2); context.fill();
    }
    const core = context.createRadialGradient(centerX, centerY, 0, centerX, centerY, minSide * .13);
    core.addColorStop(0, colorAt(.5)); core.addColorStop(1, 'rgba(0,0,0,0)');
    context.globalAlpha = settings.opacity / 100; context.fillStyle = core; context.beginPath(); context.arc(centerX, centerY, minSide * .13, 0, Math.PI * 2); context.fill();
    return;
  }

  if (settings.type === 'ring' || settings.type === 'radial') {
    const radius = minSide * (settings.type === 'radial' ? .27 : .31);
    const maxLength = minSide * (settings.type === 'radial' ? .2 : .17);
    const angleSpan = settings.type === 'radial' ? Math.PI * 2 : Math.PI * 2;
    for (let index = 0; index < count; index++) {
      const value = values[index]; const angle = index / count * angleSpan - Math.PI / 2;
      const inner = radius + (settings.type === 'radial' ? value * maxLength * .2 : 0);
      const outer = radius + maxLength * (settings.type === 'radial' ? (.22 + value * .78) : (.12 + value * .88));
      context.strokeStyle = settings.type === 'radial' ? colorAt(index / count) : colorAt(.5);
      context.globalAlpha = settings.opacity / 100 * (.46 + value * .54);
      context.lineWidth = settings.type === 'radial' ? Math.max(1.5, minSide * .006) : Math.max(1.5, minSide * .0045);
      context.beginPath(); context.moveTo(centerX + Math.cos(angle) * inner, centerY + Math.sin(angle) * inner);
      context.lineTo(centerX + Math.cos(angle) * outer, centerY + Math.sin(angle) * outer); context.stroke();
    }
    if (settings.type === 'radial') {
      context.globalAlpha = settings.opacity / 100 * .8; context.fillStyle = colorAt(.5);
      context.beginPath(); context.arc(centerX, centerY, minSide * .018, 0, Math.PI * 2); context.fill();
    }
    return;
  }

  if (settings.type === 'oscilloscope') {
    const mid = height / 2; const points = Math.min(240, Math.max(80, count * 2)); const amplitude = height * .34;
    const valuesAt = index => values[Math.min(count - 1, Math.floor(index / (points - 1) * count))];
    const yAt = index => { const fraction = index / (points - 1); return mid - (valuesAt(index) * .9 + Math.sin(fraction * Math.PI * 9 - currentTime * 2.8) * .035) * amplitude; };
    const trace = (direction, fill) => {
      context.beginPath();
      for (let index = 0; index < points; index++) { const x = index / (points - 1) * width; const y = mid + (yAt(index) - mid) * direction; if (index === 0) context.moveTo(x, y); else context.lineTo(x, y); }
      if (fill) {
        context.lineTo(width, mid); context.lineTo(0, mid); context.closePath();
        context.fillStyle = gradient(0, 0, width, 0); context.globalAlpha = settings.opacity / 100 * .18; context.fill();
      }
      context.strokeStyle = gradient(0, 0, width, 0); context.globalAlpha = settings.opacity / 100; context.lineWidth = 2.2; context.stroke();
    };
    trace(1, true); context.globalAlpha = settings.opacity / 100 * .45; trace(-1, false);
    return;
  }

  if (settings.type === 'blocks' || settings.type === 'dots') {
    const columns = Math.min(96, Math.max(16, count)); const rows = settings.type === 'dots' ? 12 : 14;
    const gap = Math.max(1, width / columns * .18); const cellWidth = Math.max(1, width / columns - gap); const cellHeight = height * .82 / rows;
    for (let column = 0; column < columns; column++) {
      const value = values[Math.min(count - 1, Math.floor(column / columns * count))]; const lit = Math.max(1, Math.round(value * rows)); const x = column * width / columns + gap / 2;
      for (let row = 0; row < rows; row++) {
        const active = row < lit; const y = height - (row + 1) * cellHeight;
        context.globalAlpha = settings.opacity / 100 * (active ? .92 : .09);
        context.fillStyle = colorAt(column / Math.max(1, columns - 1));
        if (settings.type === 'dots') { context.beginPath(); context.arc(x + cellWidth / 2, y + (cellHeight - gap) / 2, Math.max(1, Math.min(cellWidth, cellHeight - gap) * .34), 0, Math.PI * 2); context.fill(); }
        else { context.fillRect(x, y + gap / 2, cellWidth, Math.max(1, cellHeight - gap)); }
      }
    }
    return;
  }

  if (settings.type === 'circularBars') {
    const radius = minSide * .25; const maxLength = minSide * .2;
    context.globalAlpha = settings.opacity / 100 * .25; context.strokeStyle = colorAt(.5); context.lineWidth = 1; context.beginPath(); context.arc(centerX, centerY, radius, 0, Math.PI * 2); context.stroke();
    for (let index = 0; index < count; index++) {
      const value = values[index]; const angle = index / count * Math.PI * 2 - Math.PI / 2;
      const inner = radius + value * maxLength * .1; const outer = radius + maxLength * (.12 + value * .88);
      context.strokeStyle = colorAt(index / count); context.globalAlpha = settings.opacity / 100 * (.42 + value * .58); context.lineWidth = Math.max(2, minSide * .007);
      context.beginPath(); context.moveTo(centerX + Math.cos(angle) * inner, centerY + Math.sin(angle) * inner); context.lineTo(centerX + Math.cos(angle) * outer, centerY + Math.sin(angle) * outer); context.stroke();
    }
    return;
  }

  if (settings.type === 'ribbon') {
    const layers = 3; const points = Math.min(220, Math.max(100, count * 2));
    for (let layer = 0; layer < layers; layer++) {
      const base = height * (.26 + layer * .15); const amplitude = height * (.2 - layer * .035);
      context.beginPath();
      for (let index = 0; index < points; index++) {
        const fraction = index / (points - 1); const value = values[Math.min(count - 1, Math.floor(fraction * count))];
        const wave = Math.sin(fraction * Math.PI * (4 + layer) - currentTime * (1.2 + layer * .35) + layer) * .18;
        const y = base - (value * .85 + wave * value) * amplitude; const x = fraction * width;
        if (index === 0) context.moveTo(x, y); else { const prevX = (index - 1) / (points - 1) * width; const prevY = base - (values[Math.min(count - 1, Math.floor((index - 1) / (points - 1) * count))] * .85 + Math.sin((index - 1) / (points - 1) * Math.PI * (4 + layer) - currentTime * (1.2 + layer * .35) + layer) * .18 * values[Math.min(count - 1, Math.floor((index - 1) / (points - 1) * count))]) * amplitude; context.quadraticCurveTo((prevX + x) / 2, (prevY + y) / 2, x, y); }
      }
      context.strokeStyle = gradient(0, 0, width, 0); context.globalAlpha = settings.opacity / 100 * (.65 - layer * .12); context.lineWidth = Math.max(2, height * .01); context.stroke();
    }
    return;
  }

  if (settings.type === 'spiral') {
    const turns = 3.4; const points = Math.min(420, Math.max(180, count * 5));
    context.beginPath();
    for (let index = 0; index < points; index++) {
      const progress = index / (points - 1); const angle = progress * Math.PI * 2 * turns - Math.PI / 2; const value = values[Math.min(count - 1, Math.floor(progress * count))];
      const radius = minSide * (.06 + progress * .4 + value * .055); const x = centerX + Math.cos(angle) * radius; const y = centerY + Math.sin(angle) * radius;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    }
    context.strokeStyle = gradient(centerX - minSide / 2, centerY - minSide / 2, centerX + minSide / 2, centerY + minSide / 2); context.globalAlpha = settings.opacity / 100 * .9; context.lineWidth = Math.max(1.5, minSide * .0055); context.stroke();
    return;
  }

  if (settings.type === 'line' || settings.type === 'particles') {
    const mid = height / 2; const amplitude = height * (settings.type === 'particles' ? .34 : .4);
    const points = Math.min(180, Math.max(count, 64));
    const getY = index => {
      const fraction = index / (points - 1); const value = values[Math.min(count - 1, Math.floor(fraction * count))];
      const ripple = Math.sin(fraction * Math.PI * 10 - currentTime * 4.2) * .22 + Math.sin(fraction * Math.PI * 3 + currentTime * 2.1) * .1;
      return mid - (value * .85 + ripple * value) * amplitude;
    };
    const trace = sign => {
      context.beginPath();
      for (let index = 0; index < points; index++) {
        const x = index / (points - 1) * width; const y = mid + (getY(index) - mid) * sign;
        if (index === 0) context.moveTo(x, y);
        else { const previousX = (index - 1) / (points - 1) * width; const previousY = mid + (getY(index - 1) - mid) * sign; const controlX = (previousX + x) / 2; context.quadraticCurveTo(controlX, previousY, x, (previousY + y) / 2); }
      }
      context.strokeStyle = gradient(0, 0, width, 0);
      context.lineWidth = settings.type === 'particles' ? 2.6 : 2.2;
      context.stroke();
    };
    context.globalAlpha = settings.opacity / 100 * .28; trace(-1);
    context.globalAlpha = settings.opacity / 100; trace(1);
    if (settings.type === 'particles') {
      const particleCount = Math.min(100, Math.max(24, count)); context.shadowBlur = settings.glow ? 10 : 0;
      for (let index = 0; index < particleCount; index++) {
        const seed = index * 91.713; const drift = currentTime * (18 + index % 13) % width; const baseX = (Math.sin(seed) * .5 + .5) * width; const x = (baseX + (index % 2 ? drift : width - drift)) % width;
        const near = values[index % count]; const y = mid + Math.sin(seed * 1.7 + currentTime * 1.2) * (amplitude * (.28 + near * .75));
        context.fillStyle = colorAt(index / particleCount); context.globalAlpha = settings.opacity / 100 * (.22 + near * .58);
        context.beginPath(); context.arc(x, y, 1 + near * 2.7, 0, Math.PI * 2); context.fill();
      }
    }
    return;
  }

  values.forEach((value, index) => {
    const gap = Math.max(1, Math.min(4, width / count * .22));
    const barWidth = Math.max(1, width / count - gap);
    const x = index * width / count + gap / 2;
    const barHeight = Math.max(2, value * height * .82);
    const y = settings.type === 'mirror' ? (height - barHeight) / 2 : height - barHeight;
    if (settings.type === 'spectrum') {
      const barGradient = gradient(0, height, 0, 0);
      context.fillStyle = barGradient; context.globalAlpha = settings.opacity / 100 * (.6 + value * .4);
      context.beginPath(); context.roundRect(x, y, barWidth, barHeight, Math.min(barWidth / 2, 5)); context.fill();
      const cap = Math.max(2, Math.min(7, height * .025));
      context.globalAlpha = settings.opacity / 100 * .88; context.fillStyle = '#f7ffff';
      context.fillRect(x, Math.max(0, y - cap - 2), barWidth, cap);
    } else {
      context.fillStyle = colorAt(index / Math.max(1, count - 1)); context.globalAlpha = settings.opacity / 100 * (.48 + value * .52);
      context.beginPath(); context.roundRect(x, y, barWidth, barHeight, Math.min(barWidth / 2, 5)); context.fill();
      if (settings.type === 'bars' && settings.glow) { context.shadowBlur = 20; context.fillRect(x, y, barWidth, barHeight); }
    }
  });
}
