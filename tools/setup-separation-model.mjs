import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelDir = path.join(root, 'models', 'htdemucs-onnx');
const filename = 'htdemucs_fp16weights.onnx';
const revision = 'd54ed9eb60e258ea82131c6ee14578628816456a';
const expectedSize = 165_612_636;
const expectedHash = 'd05c269d0178d2a72ad484b10b11dd370193fc923201c3b27a99f848745db70a';
const url = `https://huggingface.co/StemSplitio/htdemucs-onnx/resolve/${revision}/${filename}`;
const destination = path.join(modelDir, filename);
const temporary = `${destination}.part`;

async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

await mkdir(modelDir, { recursive: true });
try {
  const info = await stat(destination);
  if (info.size === expectedSize && await checksum(destination) === expectedHash) {
    console.log(`Model đã xác thực: ${destination}`);
    process.exit(0);
  }
} catch {}

console.log(`Đang tải model HT-Demucs (~166 MB) từ revision ${revision}.`);
const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
if (!response.ok || !response.body) throw new Error(`Không tải được model (${response.status}). Hãy kiểm tra kết nối rồi chạy lại.`);
let bytes = 0; let nextLog = 16 * 1024 * 1024;
const hash = createHash('sha256');
try {
  await pipeline(response.body, new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length; hash.update(chunk);
      if (bytes >= nextLog) { console.log(`Đã tải ${Math.floor(bytes / 1048576)} MiB / 158 MiB`); nextLog += 16 * 1024 * 1024; }
      callback(null, chunk);
    },
  }), createWriteStream(temporary));
  if (bytes !== expectedSize || hash.digest('hex') !== expectedHash) throw new Error('Model tải về không khớp kích thước hoặc SHA-256; file lỗi đã bị xóa.');
  await rename(temporary, destination);
  await writeFile(path.join(modelDir, 'model.json'), JSON.stringify({ repository: 'StemSplitio/htdemucs-onnx', revision, filename, size: bytes, sha256: expectedHash, license: 'MIT' }, null, 2));
  console.log(`Model đã xác thực và cài tại: ${destination}`);
} catch (error) {
  await rm(temporary, { force: true }).catch(() => {});
  throw error;
}
