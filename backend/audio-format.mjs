const codecs = {
  wav16: { extension: 'wav', label: 'WAV 16-bit', codec: ['pcm_s16le', '-rf64', 'auto'] },
  wav24: { extension: 'wav', label: 'WAV 24-bit', codec: ['pcm_s24le', '-rf64', 'auto'] },
  wavFloat32: { extension: 'wav', label: 'WAV Float32', codec: ['pcm_f32le', '-rf64', 'auto'] },
  flac: { extension: 'flac', label: 'FLAC 24-bit', codec: ['flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', '-frame_size', '4096'] }
};

export function audioFormat(name) {
  if (!Object.hasOwn(codecs, name)) throw Object.assign(new Error('Định dạng xuất không hợp lệ.'), { status: 400 });
  return codecs[name];
}

export function audioOutputArgs(name) {
  const { codec, extension } = audioFormat(name);
  return ['-c:a', ...codec, '-f', extension];
}

// Only self-contained media demuxers are accepted in the audio workspace.
const formats = 'aac,ac3,aiff,amr,ape,asf,avi,caf,dts,eac3,flac,flv,matroska,mov,mp3,mpeg,mpegts,ogg,tta,w64,wav,webm,wv';
export function audioInputArgs(filename) {
  return ['-protocol_whitelist', 'file,pipe', '-format_whitelist', formats, '-i', filename];
}
