import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { onnxRuntime } from './optional-onnx.mjs';

const ort = onnxRuntime();

const SAMPLE_RATE = 44100;
const CHUNK = 343980; // 7.8 s at 44.1 kHz.
const OVERLAP = Math.floor(CHUNK / 4);
const STRIDE = CHUNK - OVERLAP;
const STEMS = ['drums', 'bass', 'other', 'vocals']; // Model output order.
const VALID_STEMS = new Set(STEMS);

function report(progress, message) { parentPort?.postMessage({ progress, message }); }

function supportedProviders() {
  return ort.listSupportedBackends()
    .filter(backend => backend.bundled)
    .map(backend => backend.name);
}

function outputBuffer(data, stemIndex, fromFrame, toFrame) {
  const frames = toFrame - fromFrame;
  const buffer = Buffer.allocUnsafe(frames * 2 * Float32Array.BYTES_PER_ELEMENT);
  const interleaved = new Float32Array(buffer.buffer, buffer.byteOffset, frames * 2);
  const channelSize = CHUNK;
  const leftOffset = (stemIndex * 2) * channelSize;
  const rightOffset = leftOffset + channelSize;
  for (let frame = 0, source = fromFrame; source < toFrame; frame++, source++) {
    interleaved[frame * 2] = data[leftOffset + source];
    interleaved[frame * 2 + 1] = data[rightOffset + source];
  }
  return buffer;
}

function overlapBuffer(data, stemIndex, previous, availableFrames) {
  const frames = Math.min(OVERLAP, availableFrames);
  const buffer = Buffer.allocUnsafe(frames * 2 * Float32Array.BYTES_PER_ELEMENT);
  const interleaved = new Float32Array(buffer.buffer, buffer.byteOffset, frames * 2);
  const channelSize = CHUNK;
  const leftOffset = (stemIndex * 2) * channelSize;
  const rightOffset = leftOffset + channelSize;
  for (let frame = 0; frame < frames; frame++) {
    const incoming = (frame + 0.5) / OVERLAP;
    const outgoing = 1 - incoming;
    const left = leftOffset + frame;
    const right = rightOffset + frame;
    interleaved[frame * 2] = previous[frame * 2] * outgoing + data[left] * incoming;
    interleaved[frame * 2 + 1] = previous[frame * 2 + 1] * outgoing + data[right] * incoming;
  }
  return buffer;
}

function tailForStem(data, stemIndex) {
  const tail = new Float32Array(OVERLAP * 2);
  const channelSize = CHUNK;
  const leftOffset = (stemIndex * 2) * channelSize;
  const rightOffset = leftOffset + channelSize;
  for (let frame = 0; frame < OVERLAP; frame++) {
    const source = STRIDE + frame;
    tail[frame * 2] = data[leftOffset + source];
    tail[frame * 2 + 1] = data[rightOffset + source];
  }
  return tail;
}

async function writeChunk(stream, buffer) {
  if (stream.destroyed) throw new Error('Không thể ghi file âm thanh kết quả.');
  if (!stream.write(buffer)) {
    await new Promise((resolve, reject) => {
      const cleanup = () => { stream.off('drain', onDrain); stream.off('error', onError); };
      const onDrain = () => { cleanup(); resolve(); };
      const onError = error => { cleanup(); reject(error); };
      stream.once('drain', onDrain); stream.once('error', onError);
    });
  }
}

async function runWithProvider(provider, samples, inputFrames, keptStems) {
  const { modelPath, outputDir } = workerData;
  const options = {
    executionProviders: [provider],
    intraOpNumThreads: 4,
    logSeverityLevel: 3,
    ...(provider === 'dml' ? { executionMode: 'sequential', enableMemPattern: false } : {}),
  };
  report(3, `Đang nạp model HT-Demucs · ${provider === 'dml' ? 'GPU DirectML' : 'CPU'}`);
  let session;
  const streams = new Map();
  const temporary = new Map();
  try {
    session = await ort.InferenceSession.create(modelPath, options);
    await mkdir(outputDir, { recursive: true });
    for (const stem of keptStems) {
      const tempPath = path.join(outputDir, `${stem}.f32.part`);
      temporary.set(stem, tempPath);
      const stream = createWriteStream(tempPath, { flags: 'w' });
      // Keep a listener installed so a delayed disk error cannot become an
      // unhandled worker error while ONNX is running.
      stream.failure = null;
      stream.on('error', error => { stream.failure = error; });
      streams.set(stem, stream);
    }

    const chunkCount = Math.max(1, Math.ceil(Math.max(0, inputFrames - CHUNK) / STRIDE) + 1);
    let pendingTails = null;
    let writtenFrames = 0;
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex++) {
      const startFrame = chunkIndex * STRIDE;
      const availableFrames = Math.min(CHUNK, Math.max(0, inputFrames - startFrame));
      const inputData = new Float32Array(2 * CHUNK);
      for (let frame = 0; frame < availableFrames; frame++) {
        inputData[frame] = samples[(startFrame + frame) * 2];
        inputData[CHUNK + frame] = samples[(startFrame + frame) * 2 + 1];
      }

      const input = new ort.Tensor('float32', inputData, [1, 2, CHUNK]);
      let stemsTensor;
      try {
        const result = await session.run({ mix: input });
        stemsTensor = result.stems;
      } finally {
        input.dispose();
      }
      if (!stemsTensor || stemsTensor.dims.join(',') !== `1,4,2,${CHUNK}`) {
        stemsTensor?.dispose();
        throw new Error('Model HT-Demucs trả về kích thước stem không tương thích.');
      }
      try {
        const isLast = chunkIndex === chunkCount - 1;
        const data = stemsTensor.data;
        if (pendingTails) {
          const overlapFrames = Math.min(OVERLAP, availableFrames);
          for (const stem of keptStems) {
            const stemIndex = STEMS.indexOf(stem);
            await writeChunk(streams.get(stem), overlapBuffer(data, stemIndex, pendingTails.get(stem), overlapFrames));
          }
          writtenFrames += overlapFrames;
          if (isLast) {
            const endFrame = Math.min(availableFrames, inputFrames - startFrame);
            for (const stem of keptStems) {
              const stream = streams.get(stem);
              if (stream.failure) throw stream.failure;
              await writeChunk(stream, outputBuffer(data, STEMS.indexOf(stem), overlapFrames, endFrame));
            }
            writtenFrames += Math.max(0, endFrame - overlapFrames);
          } else {
            for (const stem of keptStems) {
              const stream = streams.get(stem);
              if (stream.failure) throw stream.failure;
              await writeChunk(stream, outputBuffer(data, STEMS.indexOf(stem), OVERLAP, STRIDE));
            }
            writtenFrames += STRIDE - OVERLAP;
            pendingTails = new Map(keptStems.map(stem => [stem, tailForStem(data, STEMS.indexOf(stem))]));
          }
        } else if (isLast) {
          // Short tracks fit one model window; only write the original duration.
          for (const stem of keptStems) {
            const stream = streams.get(stem);
            if (stream.failure) throw stream.failure;
            await writeChunk(stream, outputBuffer(data, STEMS.indexOf(stem), 0, availableFrames));
          }
          writtenFrames += availableFrames;
        } else {
          for (const stem of keptStems) {
            const stream = streams.get(stem);
            if (stream.failure) throw stream.failure;
            await writeChunk(stream, outputBuffer(data, STEMS.indexOf(stem), 0, STRIDE));
          }
          writtenFrames += STRIDE;
          pendingTails = new Map(keptStems.map(stem => [stem, tailForStem(data, STEMS.indexOf(stem))]));
        }
      } finally {
        stemsTensor.dispose();
      }
      report(8 + Math.round((chunkIndex + 1) / chunkCount * 86), `Đang tách âm thanh · đoạn ${chunkIndex + 1}/${chunkCount}`);
    }

    if (writtenFrames !== inputFrames) throw new Error('Độ dài stem không khớp thời lượng âm thanh gốc.');
    for (const stream of streams.values()) stream.end();
    await Promise.all([...streams.values()].map(stream => finished(stream)));
    const files = {};
    for (const stem of keptStems) {
      const source = temporary.get(stem);
      const destination = path.join(outputDir, `${stem}.f32`);
      await rename(source, destination);
      const expectedBytes = inputFrames * 2 * Float32Array.BYTES_PER_ELEMENT;
      if ((await stat(destination)).size !== expectedBytes) throw new Error('File stem có kích thước không hợp lệ.');
      files[stem] = destination;
    }
    return { files, provider };
  } catch (error) {
    for (const stream of streams.values()) stream.destroy();
    await Promise.all([...temporary.values()].map(file => rm(file, { force: true }).catch(() => {})));
    await Promise.all(keptStems.map(stem => rm(path.join(outputDir, `${stem}.f32`), { force: true }).catch(() => {})));
    throw error;
  } finally {
    await session?.release().catch(() => {});
  }
}

async function main() {
  const { inputPath, outputDir, provider = 'auto', keepStems = STEMS } = workerData;
  if (!['auto', 'cpu', 'dml'].includes(provider)) throw new Error('Bộ xử lý ONNX không hợp lệ.');
  if (!Array.isArray(keepStems) || !keepStems.length || keepStems.some(stem => !VALID_STEMS.has(stem)) || new Set(keepStems).size !== keepStems.length) {
    throw new Error('Danh sách track cần tách không hợp lệ.');
  }
  const info = await stat(inputPath);
  if (!info.size || info.size % 8 !== 0) throw new Error('PCM đầu vào phải là float32 stereo 44,1 kHz.');
  const bytes = await readFile(inputPath);
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / Float32Array.BYTES_PER_ELEMENT);
  const inputFrames = samples.length / 2;
  if (inputFrames < 4410 || inputFrames > SAMPLE_RATE * 600) throw new Error('Thời lượng cần từ 0,1 giây đến 10 phút.');

  const available = supportedProviders();
  if (provider === 'dml' && !available.includes('dml')) throw new Error('Máy này chưa có DirectML trong ONNX Runtime. Hãy chọn Tự động hoặc CPU.');
  if (provider === 'cpu') {
    parentPort?.postMessage({ result: await runWithProvider('cpu', samples, inputFrames, keepStems) });
    return;
  }
  if (provider === 'dml') {
    parentPort?.postMessage({ result: await runWithProvider('dml', samples, inputFrames, keepStems) });
    return;
  }
  if (available.includes('dml')) {
    try {
      parentPort?.postMessage({ result: await runWithProvider('dml', samples, inputFrames, keepStems) });
      return;
    } catch (error) {
      report(4, `DirectML chưa xử lý được; đang thử lại bằng CPU (${error.message.slice(0, 160)})`);
    }
  }
  parentPort?.postMessage({ result: await runWithProvider('cpu', samples, inputFrames, keepStems) });
}

main().catch(error => parentPort?.postMessage({ error: error.message || 'Tách âm thanh thất bại.' }));
