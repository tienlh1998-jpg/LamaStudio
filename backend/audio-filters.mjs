import { audioInputArgs, audioOutputArgs } from './audio-format.mjs';
import path from 'node:path';

const MAX_CROSSFADE_SECONDS = 5;

function requirePath(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} không hợp lệ.`);
  return value;
}

function requireRunner(runFFmpeg) {
  if (typeof runFFmpeg !== 'function') throw new Error('Bộ xử lý âm thanh chưa sẵn sàng.');
}

function outputInfo(outputPath) {
  return { filename: path.basename(outputPath), mime: 'audio/wav', format: 'WAV · 44.1 kHz stereo', sampleRate: 44100, channels: 2 };
}

export async function processDenoise({ inputPath, outputPath, strength = 0.5, runFFmpeg, signal, onProgress = () => {}, intermediate = false }) {
  inputPath = requirePath(inputPath, 'File nguồn');
  outputPath = requirePath(outputPath, 'File kết quả');
  requireRunner(runFFmpeg);
  const amount = Number(strength);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1) throw new Error('Mức lọc nhiễu phải nằm trong khoảng 0 đến 1.');

  // Keep user input out of the filtergraph: strength only selects bounded values here.
  const noiseReduction = Math.max(.01, Math.round(amount * 24));
  const noiseFloor = Math.round(-30 - amount * 25);
  const residualFloor = Math.round(-38 - amount * 10);
  // Adaptive floor tracking and gain smoothing reduce musical "chirps" on full mixes.
  const filter = amount === 0 ? 'anull' : `afftdn=nr=${noiseReduction}:nf=${noiseFloor}:rf=${residualFloor}:tn=1:tr=1:gs=6`;
  try {
    await runFFmpeg([
      '-y', ...audioInputArgs(inputPath), '-map', '0:a:0', '-vn', '-af', filter,
      ...(intermediate ? audioOutputArgs('wavFloat32') : ['-ar', '44100', '-ac', '2', ...audioOutputArgs('wav16')]), outputPath,
    ], signal, { progressStart: 15, progressEnd: 96, message: amount === 0 ? 'Không lọc nhiễu · đang ghi WAV' : 'Đang giảm hiss/fizz, giữ lại nhạc cụ', onProgress });
  } catch (error) {
    if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
    throw new Error('Không thể lọc nhiễu file này. Hãy kiểm tra file âm thanh rồi thử lại.', { cause: error });
  }
  return outputInfo(outputPath);
}

export async function processJoin({ inputPaths, outputPath, crossfade = 0, runFFmpeg, signal, onProgress = () => {} }) {
  if (!Array.isArray(inputPaths) || inputPaths.length < 2 || inputPaths.length > 8) {
    throw new Error('Hãy chọn từ 2 đến 8 file âm thanh để nối.');
  }
  inputPaths = inputPaths.map((filePath, index) => requirePath(filePath, `File nguồn thứ ${index + 1}`));
  outputPath = requirePath(outputPath, 'File kết quả');
  requireRunner(runFFmpeg);

  const duration = Number(crossfade);
  if (!Number.isFinite(duration) || duration < 0 || duration > MAX_CROSSFADE_SECONDS) {
    throw new Error(`Thời lượng crossfade phải nằm trong khoảng 0 đến ${MAX_CROSSFADE_SECONDS} giây.`);
  }

  const filters = inputPaths.map((_, index) =>
    `[${index}:a:0]aresample=44100,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[a${index}]`,
  );
  let outputLabel;
  if (duration === 0) {
    filters.push(`${inputPaths.map((_, index) => `[a${index}]`).join('')}concat=n=${inputPaths.length}:v=0:a=1[out]`);
    outputLabel = '[out]';
  } else {
    let previous = 'a0';
    for (let index = 1; index < inputPaths.length; index++) {
      const next = `x${index}`;
      filters.push(`[${previous}][a${index}]acrossfade=d=${duration}:c1=tri:c2=tri[${next}]`);
      previous = next;
    }
    outputLabel = `[${previous}]`;
  }

  const args = ['-y'];
  for (const filePath of inputPaths) args.push(...audioInputArgs(filePath));
  args.push(
    '-filter_complex', filters.join(';'), '-map', outputLabel, '-vn',
    '-ar', '44100', '-ac', '2', ...audioOutputArgs('wav16'), outputPath,
  );
  try {
    await runFFmpeg(args, signal, { progressStart: 10, progressEnd: 96, message: 'Đang nối nhạc', onProgress });
  } catch (error) {
    if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
    const hint = duration > 0
      ? 'Hãy kiểm tra các file và giảm crossfade nếu đoạn nhạc quá ngắn.'
      : 'Hãy kiểm tra các file âm thanh rồi thử lại.';
    throw new Error(`Không thể nối nhạc. ${hint}`, { cause: error });
  }
  return outputInfo(outputPath);
}
