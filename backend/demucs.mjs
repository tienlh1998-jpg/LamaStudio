import { Worker } from 'node:worker_threads';

export async function separateTracks({ inputPath, outputDir, modelPath, keepStems, provider = 'auto', signal, progress = () => {} }) {
  if (!['auto', 'cpu', 'dml'].includes(provider)) throw new Error('Bộ xử lý không hợp lệ.');
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./separation-worker.mjs', import.meta.url), {
      workerData: { inputPath, outputDir, modelPath, keepStems, provider },
    });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      error ? reject(error) : resolve(value);
    };
    const abort = () => {
      worker.terminate().catch(() => {});
      finish(new Error('Đã hủy tác vụ.'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    worker.on('message', message => {
      if (message.progress !== undefined) progress(message.progress, message.message);
      if (message.error) finish(new Error(message.error));
      if (message.result) finish(null, message.result.files);
    });
    worker.on('error', finish);
    worker.on('exit', code => {
      if (!settled && !signal?.aborted) finish(new Error(`Bộ xử lý tách nhạc dừng trước khi hoàn tất (${code}).`));
    });
  });
}
