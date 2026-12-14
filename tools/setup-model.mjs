import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'models', 'omni-300m');
const repo = 'EmreAkgul/omniASR-CTC-300M-v2-ONNX';
const revision = '6c1096d65763f1d268a7ed61fe8874596f0a4eb8';
const files = {
  'fp16/model.onnx': { size: 627717, sha256: 'efa1da092da0ecd5266ef6bf163464e0b7b1af8ed27f718ab1ea670795d30c51' },
  'fp16/model.onnx.data': { size: 677832896, sha256: 'c01358133474008cfb70cb20ff923895660ff351e73be24c5ec5b3a53421bd8d' },
  'tokenizer.model': { size: 91481, sha256: '8aa11a1092142ef472537476ef6e76541123e2f0d789b79f3ebd119008240b1e' },
  LICENSE: { size: 10936, sha256: '3b22401ab022946d92dd29559bf219b04b5505aab6efeaf806a5d7e144341e59' },
};
const base = `https://huggingface.co/${repo}/resolve/${revision}`;

async function checksum(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
async function valid(filename) {
  const expected = files[filename]; const destination = path.join(root, filename);
  const info = await stat(destination).catch(() => null);
  return Boolean(info?.isFile() && info.size === expected.size && await checksum(destination) === expected.sha256);
}
async function fetchManifest() {
  try {
    const response = await fetch(`${base}/config.json`, { signal: AbortSignal.timeout(30000) });
    return response.ok ? await response.json() : null;
  } catch { return null; }
}
async function writeConfig(manifest) {
  await writeFile(path.join(root, 'config.json'), JSON.stringify({ ...manifest, repository: repo, revision, files: manifest?.files || files }, null, 2));
}

await mkdir(path.join(root, 'fp16'), { recursive: true });
const validFiles = await Promise.all(Object.keys(files).map(valid));
if (validFiles.every(Boolean)) {
  if (!(await stat(path.join(root, 'config.json')).catch(() => null))) await writeConfig(await fetchManifest());
  console.log(`Model đã xác thực: ${root} · revision ${revision}`);
  process.exit(0);
}

console.log(`Đang tải model Omni 300M từ revision ${revision}.`);
const manifest = await fetchManifest();
for (const filename of Object.keys(files)) {
  const expected = files[filename]; const destination = path.join(root, filename);
  if (await valid(filename)) { console.log(`Verified: ${filename}`); continue; }
  console.log(`Downloading ${filename} (${Math.round(expected.size / 1048576)} MiB)`);
  const response = await fetch(`${base}/${filename}`, { signal: AbortSignal.timeout(30 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`Download failed: ${filename} (${response.status})`);
  const temporary = destination + '.part';
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary));
    const info = await stat(temporary);
    if (info.size !== expected.size || await checksum(temporary) !== expected.sha256) throw new Error(`Checksum mismatch: ${filename}`);
    await rename(temporary, destination);
  } catch (error) { await rm(temporary, { force: true }).catch(() => {}); throw error; }
}
await writeConfig(manifest);
console.log(`Model ready: ${root} · revision ${revision}`);
