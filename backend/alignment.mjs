import { readFile } from 'node:fs/promises';
import { parentPort, workerData, isMainThread } from 'node:worker_threads';
import { onnxRuntime } from './optional-onnx.mjs';

const MAX_ALIGNMENT_BYTES = 512 * 1024 * 1024;

export function readTokenizer(buffer) {
  const varint = state => {
    let result = 0; let multiplier = 1;
    while (state.position < buffer.length) {
      const byte = buffer[state.position++]; result += (byte & 127) * multiplier;
      if (byte < 128) return result; multiplier *= 128;
      if (multiplier > Number.MAX_SAFE_INTEGER) throw new Error('Tokenizer varint quá lớn.');
    }
    throw new Error('Tokenizer bị thiếu dữ liệu.');
  };
  const state = { position: 0 }; const pieces = [];
  const skip = (wire, state) => {
    if (wire === 0) varint(state);
    else if (wire === 1) state.position += 8;
    else if (wire === 2) { const length = varint(state); state.position += length; }
    else if (wire === 5) state.position += 4;
    else throw new Error('Không đọc được tokenizer.');
  };
  while (state.position < buffer.length) {
    const tag = varint(state);
    if (tag !== 10) { skip(tag & 7, state); continue; }
    const length = varint(state); const end = state.position + length; let piece = '';
    while (state.position < end) {
      const field = varint(state);
      if (field === 10) { const size = varint(state); piece = buffer.toString('utf8', state.position, state.position + size); state.position += size; }
      else skip(field & 7, state);
    }
    pieces.push(piece.replaceAll('▁', ' '));
  }
  if (pieces.length !== 10288) throw new Error(`Tokenizer không tương thích: ${pieces.length} mục.`);
  return pieces;
}

export function prepareTranscript(lines, pieces) {
  const vocabulary = new Map(pieces.map((piece, index) => [piece, index]));
  const tokens = []; const words = []; const unknown = new Set();
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    for (const text of lines[lineIndex].text.trim().split(/\s+/u)) {
      const letters = [...text.normalize('NFKC')].filter(character => /[\p{L}\p{N}]/u.test(character));
      if (!letters.length) continue;
      if (tokens.length) tokens.push({ id: vocabulary.get(' '), alternatives: [vocabulary.get(' ')] });
      const startToken = tokens.length;
      for (const character of letters) {
        const alternatives = [...new Set([character.toLocaleLowerCase(), character.toLocaleUpperCase(), character].map(value => vocabulary.get(value)).filter(value => Number.isInteger(value) && value > 3))];
        if (!alternatives.length) { unknown.add(character); continue; }
        tokens.push({ id: alternatives[0], alternatives });
      }
      words.push({ text, lineIndex, startToken, endToken: tokens.length - 1 });
    }
  }
  if (unknown.size) throw new Error(`Model không hỗ trợ các ký tự: ${[...unknown].slice(0, 15).join(' ')}. Hãy sửa lời trước khi căn.`);
  if (!tokens.length) throw new Error('Chưa có lời để căn thời gian.');
  return { tokens, words };
}

export function forcedAlignment(rows, times, tokens) {
  const frameCount = times.length; const states = tokens.length * 2 + 1; const stride = tokens.length + 1;
  if (frameCount * (states + stride * 4) > MAX_ALIGNMENT_BYTES) throw new Error('Bài quá dài hoặc quá nhiều lời cho một lượt (giới hạn bộ nhớ khoảng 512 MB). Hãy tách thành các dự án ngắn hơn.');
  if (tokens.length > frameCount) throw new Error('Số ký tự vượt số khung âm thanh. Hãy kiểm tra lời và file nhạc.');
  const trace = new Uint8Array(frameCount * states);
  let previous = new Float32Array(states).fill(-Infinity); previous[0] = 0;
  let current = new Float32Array(states);
  for (let frame = 0; frame < frameCount; frame++) {
    current.fill(-Infinity);
    const offset = frame * states; const emission = frame * stride;
    for (let state = 0; state <= Math.min(states - 1, frame * 2 + 1); state++) {
      let best = previous[state]; let step = 0;
      if (state > 0 && previous[state - 1] > best) { best = previous[state - 1]; step = 1; }
      if (state > 1 && state % 2 && tokens[(state - 1) / 2].id !== tokens[(state - 3) / 2].id && previous[state - 2] > best) { best = previous[state - 2]; step = 2; }
      current[state] = best + rows[emission + (state % 2 ? (state + 1) / 2 : 0)]; trace[offset + state] = step;
    }
    [previous, current] = [current, previous];
  }
  let state = previous[states - 1] >= previous[states - 2] ? states - 1 : states - 2;
  if (!Number.isFinite(previous[state])) throw new Error('Không tìm được đường căn lời. Kiểm tra lời có khớp bài hát không.');
  const spans = tokens.map(() => ({ start: Infinity, end: 0, total: 0, count: 0 }));
  for (let frame = frameCount - 1; frame >= 0; frame--) {
    if (state % 2) {
      const tokenIndex = (state - 1) / 2; const span = spans[tokenIndex];
      span.start = times[frame]; span.end = Math.max(span.end, times[frame] + .02);
      span.total += rows[frame * stride + tokenIndex + 1]; span.count++;
    }
    state -= trace[frame * states + state];
  }
  return spans;
}

export function availableProviders() {
  let available;
  try { available = onnxRuntime().listSupportedBackends().filter(provider => provider.bundled).map(provider => provider.name); }
  catch { return []; }
  return available.includes('dml') ? ['auto', 'dml', 'cpu'] : ['auto', 'cpu'];
}

export async function align(options, progress = () => {}) {
  const requested = options.provider || 'auto';
  if (!['auto', 'dml', 'cpu'].includes(requested)) throw new Error('Bộ xử lý không hợp lệ.');
  const providers = availableProviders();
  if (!providers.length) throw new Error('Optional ONNX runtime unavailable.');
  if (requested === 'dml' && !providers.includes('dml')) throw new Error('Bản runtime trên máy này chưa có GPU DirectML. Hãy chọn CPU hoặc Tự động.');
  const selected = requested === 'auto' ? providers.includes('dml') ? 'dml' : 'cpu' : requested;
  try { return await alignWithProvider({ ...options, provider: selected }, progress); }
  catch (error) {
    if (!error.computeFailure || requested !== 'auto' || selected === 'cpu') throw error;
    progress(2, 'GPU chưa chạy được tác vụ này; đang thử lại bằng CPU');
    const result = await alignWithProvider({ ...options, provider: 'cpu' }, progress);
    return { ...result, fallbackReason: error.message };
  }
}

async function alignWithProvider({ modelPath, tokenizerPath, pcmPath, lines, provider }, progress) {
  const ort = onnxRuntime();
  const pieces = readTokenizer(await readFile(tokenizerPath));
  const { tokens, words } = prepareTranscript(lines, pieces);
  const buffer = await readFile(pcmPath);
  const samples = new Float32Array(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  if (samples.length < 1600 || samples.length > 16000 * 600) throw new Error('Âm thanh cần dài từ 0,1 giây đến 10 phút.');
  const chunkSize = 16000 * 15;
  const expectedFrames = Math.ceil(samples.length / 320);
  const chunkCount = Math.ceil(samples.length / chunkSize);
  const stride = tokens.length + 1; const states = tokens.length * 2 + 1;
  const maxFrames = expectedFrames + chunkCount + 8;
  if (maxFrames * (states + stride * 4) > MAX_ALIGNMENT_BYTES) throw new Error('Bài quá dài hoặc quá nhiều lời cho một lượt (giới hạn bộ nhớ khoảng 512 MB). Hãy chia nhỏ dự án hoặc giảm lời.');
  const matrix = new Float32Array(maxFrames * stride); const times = []; let frameTotal = 0;
  const computeLabel = provider === 'dml' ? 'GPU DirectML + CPU' : 'CPU';
  progress(3, `Đang nạp Omni 300M · ${computeLabel}`);
  let session;
  try {
    session = await ort.InferenceSession.create(modelPath, {
      executionProviders: [provider], intraOpNumThreads: 4, logSeverityLevel: 3,
      ...(provider === 'dml' ? { executionMode: 'sequential', enableMemPattern: false } : {})
    });
  } catch (error) { throw Object.assign(new Error(`${computeLabel}: ${error.message}`), { computeFailure: true }); }
  try {
    for (let start = 0; start < samples.length; start += chunkSize) {
      const end = Math.min(samples.length, start + chunkSize);
      if (end - start < 400) break;
      const audio = samples.slice(start, end); let mean = 0; let variance = 0;
      for (const sample of audio) mean += sample; mean /= audio.length;
      for (const sample of audio) variance += (sample - mean) ** 2;
      const scale = 1 / Math.sqrt(variance / audio.length + 1e-5);
      for (let index = 0; index < audio.length; index++) audio[index] = (audio[index] - mean) * scale;
      const input = new ort.Tensor('float32', audio, [1, audio.length]);
      let output;
      try { output = await session.run({ audio: input }); }
      catch (error) { throw Object.assign(new Error(`${computeLabel}: ${error.message}`), { computeFailure: true }); }
      finally { input.dispose(); }
      const logits = output.logits; const [batch, frames, classes] = logits.dims;
      if (batch !== 1 || classes !== pieces.length) throw new Error('Đầu ra model không tương thích tokenizer.');
      const selected = new Float32Array(frames * stride);
      for (let frame = 0; frame < frames; frame++) {
        const offset = frame * classes; let maximum = -Infinity;
        for (let label = 0; label < classes; label++) maximum = Math.max(maximum, logits.data[offset + label]);
        selected[frame * stride] = logits.data[offset] - maximum;
        for (let index = 0; index < tokens.length; index++) {
          let best = -Infinity;
          for (const alternative of tokens[index].alternatives) best = Math.max(best, logits.data[offset + alternative]);
          selected[frame * stride + index + 1] = best - maximum;
        }
        times.push((start + frame * 320 + 200) / 16000);
      }
      if (frameTotal + frames > maxFrames) throw new Error('Đầu ra model dài hơn dự kiến. Hãy chia nhỏ dự án.');
      matrix.set(selected, frameTotal * stride); frameTotal += frames;
      for (const tensor of Object.values(output)) tensor.dispose();
      progress(8 + Math.round(end / samples.length * 76), `${computeLabel} · đã phân tích ${Math.round(end / 16000)}/${Math.round(samples.length / 16000)} giây`);
    }
  } finally { await session.release(); }
  progress(88, 'Đang tìm vị trí từng từ trong âm thanh');
  const spans = forcedAlignment(matrix, times, tokens);
  const result = lines.map(line => ({ ...line, words: [] }));
  for (const word of words) {
    const selected = spans.slice(word.startToken, word.endToken + 1);
    const start = Math.min(...selected.map(span => span.start)); const end = Math.min(samples.length / 16000, Math.max(...selected.map(span => span.end)));
    const count = selected.reduce((sum, span) => sum + span.count, 0);
    const mismatch = selected.reduce((sum, span) => sum + span.total, 0) / Math.max(1, count);
    if (!Number.isFinite(start) || end <= start) throw new Error('Có từ chưa căn được. Hãy kiểm tra lời hoặc thử file vocal.');
    result[word.lineIndex].words.push({ text: word.text, start: +start.toFixed(3), end: +end.toFixed(3), review: mismatch < -3 || end - start < .04, source: 'omni-ctc' });
  }
  for (const line of result) if (line.words.length) { line.start = line.words[0].start; line.end = line.words.at(-1).end; }
  const allWords = result.flatMap(line => line.words);
  for (let index = 0; index < allWords.length; index++) {
    const gap = (allWords[index + 1]?.start ?? samples.length / 16000) - allWords[index].end;
    if (gap > .35) allWords[index].review = true;
  }
  progress(100, 'Đã căn xong · hãy nghe và kiểm tra các từ được đánh dấu');
  return { lines: result, engine: `Omni CTC 300M v2 · ${computeLabel}`, provider, reviewCount: result.flatMap(line => line.words).filter(word => word.review).length, duration: samples.length / 16000 };
}

if (!isMainThread) {
  align(workerData, (progress, message) => parentPort.postMessage({ progress, message })).then(result => parentPort.postMessage({ result })).catch(error => parentPort.postMessage({ error: error.message }));
}
