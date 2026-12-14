export function normalizeTrackVolume(value) {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 100;
}

export function mixTrackGains(audioVolume, backgroundVolume) {
  const audio = normalizeTrackVolume(audioVolume) / 100;
  const background = normalizeTrackVolume(backgroundVolume) / 100;
  // Leave headroom when summing two tracks, while preserving their balance.
  const scale = audio && background ? Math.max(1, (audio + background) / .89) : 1;
  return { audio: audio / scale, background: background / scale };
}
