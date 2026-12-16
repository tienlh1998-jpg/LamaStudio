import { createReadStream, createWriteStream } from 'node:fs';
import { open, mkdir, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { validateProject } from '../src/store.js';
import { atomicJson, syncFile } from './project-store.mjs';

const maxMedia = 512 * 1024 * 1024;
const acceptedImages = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'];
const acceptedBackgroundVideos = ['video/mp4', 'video/webm'];
const crcTable = Uint32Array.from({ length: 256 }, (_, initial) => { let value = initial; for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ value >>> 1 : value >>> 1; return value >>> 0; });
function crcUpdate(value, data) { for (const byte of data) value = crcTable[(value ^ byte) & 255] ^ value >>> 8; return value >>> 0; }
const crc = data => (crcUpdate(0xffffffff, data) ^ 0xffffffff) >>> 0;
const sha = data => createHash('sha256').update(data).digest('hex');
async function fileIntegrity(filename) {
  const hash = createHash('sha256'); let checksum = 0xffffffff; let size = 0;
  for await (const chunk of createReadStream(filename)) { hash.update(chunk); checksum = crcUpdate(checksum, chunk); size += chunk.length; }
  return { size, sha256: hash.digest('hex'), crc: (checksum ^ 0xffffffff) >>> 0 };
}

export async function preparePackage(record, getMedia) {
  if (!record) throw new Error('Không tìm thấy dự án để đóng gói.');
  const project = validateProject(record.project); const assets = []; const entries = [];
  const slides = project.backgroundSlides || [];
  for (const [role, field, nameField] of [['audio', 'audioAsset', 'audioName'], ['vocal', 'alignmentVocalAsset', null], ['videoAudio', 'backgroundAudioAsset', null]]) {
    if (!project[field]) { if ((nameField && project[nameField]) || (role === 'audio' && project.audioSource === 'demo')) throw new Error(`Thiếu file ${role === 'audio' ? 'nhạc' : 'âm thanh video nền'}: hãy chọn lại nguồn trước khi đóng gói.`); continue; }
    const media = await getMedia(project[field]); const integrity = await fileIntegrity(media.path);
    if (integrity.size > maxMedia) throw new Error('File media vượt 512 MB.');
    const entry = `media/${role}.bin`;
    assets.push({ role, entry, name: media.name, type: media.type, size: integrity.size, sha256: integrity.sha256 });
    entries.push({ name: entry, filename: media.path, ...integrity });
  }
  if (slides.length) {
    for (const [index, slide] of slides.entries()) {
      if (!slide.asset) throw new Error('Slideshow còn ảnh chưa được lưu. Hãy thêm lại ảnh trước khi đóng gói.');
      const media = await getMedia(slide.asset);
      if (!acceptedImages.includes(media.type) || media.type === 'image/gif') throw new Error('Slideshow chỉ hỗ trợ ảnh tĩnh PNG, JPG, WebP hoặc SVG.');
      const integrity = await fileIntegrity(media.path);
      if (integrity.size > maxMedia) throw new Error('File media vượt 512 MB.');
      const role = `background-${index + 1}`; const entry = `media/${role}.bin`;
      assets.push({ role, entry, name: media.name, type: media.type, size: integrity.size, sha256: integrity.sha256 });
      entries.push({ name: entry, filename: media.path, ...integrity });
    }
  } else if (project.backgroundAsset) {
    const media = await getMedia(project.backgroundAsset); const integrity = await fileIntegrity(media.path);
    if (integrity.size > maxMedia) throw new Error('File media vượt 512 MB.');
    const entry = 'media/background.bin';
    assets.push({ role: 'background', entry, name: media.name, type: media.type, size: integrity.size, sha256: integrity.sha256 });
    entries.push({ name: entry, filename: media.path, ...integrity });
  } else if (project.backgroundName) throw new Error('Thiếu file ảnh/video nền: hãy chọn lại nguồn trước khi đóng gói.');
  if (project.overlay?.asset) {
    const media = await getMedia(project.overlay.asset);
    if (!acceptedImages.includes(media.type)) throw new Error('Lớp phủ phải là file ảnh: hãy chọn lại ảnh/logo trước khi đóng gói.');
    const integrity = await fileIntegrity(media.path);
    if (integrity.size > maxMedia) throw new Error('File media vượt 512 MB.');
    const entry = 'media/overlay.bin';
    assets.push({ role: 'overlay', entry, name: media.name, type: media.type, size: integrity.size, sha256: integrity.sha256 });
    entries.push({ name: entry, filename: media.path, ...integrity });
  }
  const projectData = Buffer.from(JSON.stringify(project));
  if (projectData.length > 4000000) throw new Error('Metadata dự án vượt giới hạn 4 MB. Hãy chia nhỏ dự án trước khi đóng gói.');
  const manifest = { format: 'luma-project', version: 1, createdAt: new Date().toISOString(), project: { entry: 'project.json', size: projectData.length, sha256: sha(projectData) }, assets };
  const manifestData = Buffer.from(JSON.stringify(manifest, null, 2));
  entries.unshift({ name: 'manifest.json', data: manifestData, size: manifestData.length, crc: crc(manifestData) }, { name: 'project.json', data: projectData, size: projectData.length, crc: crc(projectData) });
  let size = 22;
  for (const entry of entries) size += 30 + 46 + Buffer.byteLength(entry.name) * 2 + entry.size;
  return { entries, manifest, size, project, revision: record.revision };
}

export async function* packageStream(bundle) {
  const directory = []; let position = 0;
  for (const entry of bundle.entries) {
    const name = Buffer.from(entry.name); const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(0, 8); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(entry.crc, 14); header.writeUInt32LE(entry.size, 18); header.writeUInt32LE(entry.size, 22); header.writeUInt16LE(name.length, 26);
    directory.push({ ...entry, offset: position }); yield header; yield name; position += header.length + name.length;
    if (entry.data) yield entry.data;
    else { let bytes = 0; for await (const chunk of createReadStream(entry.filename)) { bytes += chunk.length; yield chunk; } if (bytes !== entry.size) throw new Error('Media đã thay đổi trong khi đóng gói.'); }
    position += entry.size;
  }
  const directoryStart = position;
  for (const entry of directory) {
    const name = Buffer.from(entry.name); const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(20, 6); header.writeUInt16LE(0x800, 8); header.writeUInt16LE(33, 14);
    header.writeUInt32LE(entry.crc, 16); header.writeUInt32LE(entry.size, 20); header.writeUInt32LE(entry.size, 24); header.writeUInt16LE(name.length, 28); header.writeUInt32LE(entry.offset, 42);
    yield header; yield name; position += header.length + name.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(directory.length, 8); end.writeUInt16LE(directory.length, 10); end.writeUInt32LE(position - directoryStart, 12); end.writeUInt32LE(directoryStart, 16); yield end;
}

async function readZip(filename) {
  const handle = await open(filename, 'r');
  try {
    const info = await handle.stat(); if (info.size < 22 || info.size > maxMedia * 2 + 10000000) throw new Error('Kích thước gói dự án không hợp lệ.');
    const tail = Buffer.alloc(Math.min(65557, info.size)); await handle.read(tail, 0, tail.length, info.size - tail.length);
    let endOffset = -1;
    for (let index = tail.length - 22; index >= 0; index--) if (tail.readUInt32LE(index) === 0x06054b50 && index + 22 + tail.readUInt16LE(index + 20) === tail.length) { endOffset = index; break; }
    if (endOffset < 0) throw new Error('Không đọc được cấu trúc ZIP của gói .luma.');
    const count = tail.readUInt16LE(endOffset + 10); const size = tail.readUInt32LE(endOffset + 12); const offset = tail.readUInt32LE(endOffset + 16);
    if (tail.readUInt16LE(endOffset + 4) || tail.readUInt16LE(endOffset + 6) || tail.readUInt16LE(endOffset + 8) !== count || count < 2 || count > 32 || size > 8192 || offset + size !== info.size - tail.length + endOffset) throw new Error('Gói .luma không hỗ trợ ZIP chia phần, ZIP64 hoặc cấu trúc lạ.');
    const central = Buffer.alloc(size); await handle.read(central, 0, size, offset); const entries = new Map(); let cursor = 0;
    for (let index = 0; index < count; index++) {
      if (cursor + 46 > size || central.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Danh mục ZIP bị lỗi.');
      const flags = central.readUInt16LE(cursor + 8); const method = central.readUInt16LE(cursor + 10); const compressed = central.readUInt32LE(cursor + 20); const length = central.readUInt32LE(cursor + 24); const nameLength = central.readUInt16LE(cursor + 28); const extra = central.readUInt16LE(cursor + 30); const comment = central.readUInt16LE(cursor + 32); const localOffset = central.readUInt32LE(cursor + 42);
      const next = cursor + 46 + nameLength + extra + comment;
      if (next > size || flags & ~0x808 || method !== 0 || compressed !== length || length > maxMedia || central.readUInt16LE(cursor + 34)) throw new Error('Gói không phải ZIP .luma v1 được hỗ trợ (không nén/không mật khẩu).');
      const name = central.toString('utf8', cursor + 46, cursor + 46 + nameLength);
      if ((!['manifest.json', 'project.json', 'media/audio.bin', 'media/vocal.bin', 'media/background.bin', 'media/videoAudio.bin', 'media/overlay.bin'].includes(name) && !/^media\/background-(?:[1-9]|1[0-2])\.bin$/.test(name)) || entries.has(name)) throw new Error('Gói chứa tên tệp không hợp lệ hoặc bị trùng.');
      const local = Buffer.alloc(30); const read = await handle.read(local, 0, 30, localOffset);
      if (read.bytesRead !== 30 || local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(8) !== 0 || local.readUInt16LE(6) !== flags) throw new Error('Header ZIP không nhất quán.');
      const localName = Buffer.alloc(local.readUInt16LE(26)); await handle.read(localName, 0, localName.length, localOffset + 30);
      if (localName.toString('utf8') !== name) throw new Error('Tên tệp ZIP không nhất quán.');
      const start = localOffset + 30 + localName.length + local.readUInt16LE(28);
      if (localOffset >= offset || start + length > offset || start < 30) throw new Error('Vùng dữ liệu ZIP không hợp lệ.');
      entries.set(name, { name, start, size: length, crc: central.readUInt32LE(cursor + 16), localOffset }); cursor = next;
    }
    if (cursor !== size) throw new Error('Danh mục ZIP có dữ liệu thừa.');
    const ranges = [...entries.values()].sort((first, second) => first.localOffset - second.localOffset);
    for (let index = 1; index < ranges.length; index++) if (ranges[index].localOffset < ranges[index - 1].start + ranges[index - 1].size) throw new Error('Các tệp ZIP bị chồng vùng dữ liệu.');
    return entries;
  } finally { await handle.close(); }
}

async function entryJson(filename, entry, limit) {
  if (!entry || entry.size > limit) throw new Error('Gói thiếu metadata hợp lệ.');
  const chunks = []; for await (const chunk of createReadStream(filename, { start: entry.start, end: entry.start + entry.size - 1 })) chunks.push(chunk);
  const data = Buffer.concat(chunks); if (crc(data) !== entry.crc) throw new Error('Metadata bị lỗi CRC.');
  return { value: JSON.parse(data.toString('utf8')), data };
}

export async function importPackage(filename, mediaRoot, store) {
  const entries = await readZip(filename); const { value: manifest } = await entryJson(filename, entries.get('manifest.json'), 65536);
  if (manifest.format !== 'luma-project' || manifest.version !== 1 || manifest.project?.entry !== 'project.json' || !Array.isArray(manifest.assets) || manifest.assets.length > 32) throw new Error('Không phải gói dự án .luma v1.');
  const { value, data } = await entryJson(filename, entries.get('project.json'), 4000000);
  if (data.length !== manifest.project.size || sha(data) !== manifest.project.sha256) throw new Error('Nội dung dự án không khớp mã SHA-256.');
  const project = validateProject(value); project.id = randomUUID(); project.updatedAt = Date.now();
  const required = new Set(['manifest.json', 'project.json']); const roles = new Set(); const created = [];
  const staged = [];
  const sourceRefs = { audio: project.audioAsset, vocal: project.alignmentVocalAsset, background: project.backgroundAsset, videoAudio: project.backgroundAudioAsset, overlay: project.overlay?.asset || '', slides: (project.backgroundSlides || []).map(slide => slide.asset) };
  project.audioAsset = ''; project.alignmentVocalAsset = ''; project.backgroundAsset = ''; project.backgroundAudioAsset = ''; project.overlay.asset = '';
  for (const slide of project.backgroundSlides || []) slide.asset = '';
  try {
    await mkdir(mediaRoot, { recursive: true });
    for (const asset of manifest.assets) {
      const slideRole = /^background-(\d+)$/.exec(asset.role);
      if ((!['audio', 'vocal', 'background', 'videoAudio', 'overlay'].includes(asset.role) && !slideRole) || roles.has(asset.role) || asset.entry !== `media/${asset.role}.bin` || !/^[a-f0-9]{64}$/.test(asset.sha256) || typeof asset.name !== 'string' || typeof asset.type !== 'string') throw new Error('Metadata media không hợp lệ.');
      if (asset.role === 'background' ? (!acceptedImages.includes(asset.type) && !acceptedBackgroundVideos.includes(asset.type)) : slideRole ? (!acceptedImages.includes(asset.type) || asset.type === 'image/gif') : asset.role === 'overlay' ? !acceptedImages.includes(asset.type) : !asset.type.startsWith('audio/')) throw new Error('Loại media không được hỗ trợ.');
      const entry = entries.get(asset.entry); if (!entry || entry.size !== asset.size || entry.size < 1) throw new Error('Gói thiếu file media hoặc sai kích thước.');
      required.add(asset.entry); roles.add(asset.role); const id = randomUUID(); const destination = path.join(mediaRoot, id + '.bin'); created.push(id);
      const hash = createHash('sha256'); let checksum = 0xffffffff;
      const verify = new Transform({ transform(chunk, encoding, callback) { hash.update(chunk); checksum = crcUpdate(checksum, chunk); callback(null, chunk); } });
      await pipeline(createReadStream(filename, { start: entry.start, end: entry.start + entry.size - 1 }), verify, createWriteStream(destination + '.part'));
      if (hash.digest('hex') !== asset.sha256 || ((checksum ^ 0xffffffff) >>> 0) !== entry.crc) throw new Error('File media bị lỗi SHA-256 hoặc CRC.');
      await syncFile(destination + '.part');
      staged.push({ destination, metadata: path.join(mediaRoot, id + '.json'),
        value: { id, name: asset.name.slice(0, 200), type: asset.type, size: asset.size } });
      if (asset.role === 'overlay') { project.overlay.asset = id; project.overlay.name = asset.name.slice(0, 200); }
      else if (asset.role === 'background') { project.backgroundAsset = id; project.backgroundType = acceptedBackgroundVideos.includes(asset.type) ? 'video' : 'image'; }
      else if (slideRole) {
        const slide = project.backgroundSlides?.[Number(slideRole[1]) - 1];
        if (!slide) throw new Error('Gói có ảnh slideshow không khớp dự án.');
        slide.asset = id; slide.name = asset.name.slice(0, 200); slide.type = 'image';
      } else project[{ audio: 'audioAsset', vocal: 'alignmentVocalAsset', videoAudio: 'backgroundAudioAsset' }[asset.role]] = id;
    }
    if (required.size !== entries.size) throw new Error('Gói có file không được khai báo.');
    for (const role of ['audio', 'vocal', 'background', 'videoAudio', 'overlay']) {
      if (role === 'background' && project.backgroundSlides?.length) continue;
      const nameField = role === 'audio' ? 'audioName' : role === 'background' ? 'backgroundName' : null;
      if ((sourceRefs[role] || (nameField && project[nameField]) || (role === 'audio' && project.audioSource === 'demo')) && !roles.has(role)) throw new Error('Gói chưa chứa đủ media của dự án.');
    }
    if (project.backgroundSlides?.length) {
      project.backgroundType = 'image';
      project.backgroundSlides.forEach((slide, index) => { if (sourceRefs.slides[index] && !slide.asset) throw new Error('Gói chưa chứa đủ ảnh slideshow.'); });
    }
    project.audioFromBackground = sourceRefs.background && project.audioFromBackground === sourceRefs.background ? project.backgroundAsset : '';
    const assets = staged.flatMap(item => [item.destination, item.metadata]);
    const stage = async () => {
      for (const item of staged) {
        await rename(item.destination + '.part', item.destination);
        await atomicJson(item.metadata, item.value);
      }
    };
    if (!store.journal) await stage();
    return await store.save(project, null, 'import', { assets, rollback: [...assets, ...staged.map(item => item.destination + '.part')], stage });
  } catch (error) {
    if (!error.preserveAssets) {
      for (const id of created) for (const extension of ['.bin', '.bin.part', '.json']) {
        await rm(path.join(mediaRoot, id + extension), { force: true }).catch(() => {});
      }
    }
    throw error;
  }
}

export async function receivePackage(request, dataRoot, mediaRoot, store) {
  const folder = path.join(dataRoot, 'imports'); await mkdir(folder, { recursive: true }); const filename = path.join(folder, randomUUID() + '.zip'); let size = 0;
  const limiter = new Transform({ transform(chunk, encoding, callback) { size += chunk.length; if (size > maxMedia * 2 + 10000000) callback(new Error('Gói dự án vượt giới hạn dung lượng.')); else callback(null, chunk); } });
  try { await pipeline(request, limiter, createWriteStream(filename)); return await importPackage(filename, mediaRoot, store); }
  finally { await rm(filename, { force: true }); }
}

export async function sendPackage(response, bundle) {
  const name = `${bundle.project.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'Minh-Am-Studio-project'}.luma.zip`;
  response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': bundle.size, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="Minh-Am-Studio-project.luma.zip"; filename*=UTF-8''${encodeURIComponent(name)}` });
  await pipeline(Readable.from(packageStream(bundle)), response);
}
