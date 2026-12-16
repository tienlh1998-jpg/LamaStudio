import { compileEffect, normalizeSteps } from './effect-registry.mjs';
import { audioInputArgs, audioOutputArgs } from './audio-format.mjs';
import { copyFile, mkdir, readFile, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { atomicJson, syncFile } from './project-store.mjs';
import { masterAudio, masterFormat } from './audio-master.mjs';
import { audioMetadata, quickMetrics } from './source-tools.mjs';
import { guardWorkspacePath } from './mcp-service.mjs';

const UUID = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const title = z.string().trim().min(1).max(160);
const seconds = z.number().min(0).max(30);
const adjustment = z.strictObject({
  gap: seconds.default(0), crossfade: seconds.default(0), fadeIn: seconds.default(0), fadeOut: seconds.default(0),
  targetLufs: z.union([z.literal(-14), z.literal(-16), z.literal(-23), z.null()]).default(null)
});
const trackEdit = z.strictObject({ id: UUID, title, ...adjustment.shape });
const noteRequest = z.strictObject({
  revision: z.number().int().positive(), roster: z.enum(['draft', 'locked']),
  beforeId: UUID, afterId: UUID, settings: z.tuple([seconds, seconds, seconds, seconds]),
  mono: z.boolean(), matched: z.boolean(), note: z.string().max(4000).optional()
});
const rate = 48000;
const samples = seconds => Math.round(seconds * rate);
const fail = (status, message) => Object.assign(new Error(message), { status });
const albumChecksum = album => createHash('sha256').update(JSON.stringify(album)).digest('hex');
function checkAlbum(album, id) {
  if (album?.id !== id || album.schemaVersion !== 1 || !Number.isSafeInteger(album.revision) ||
      !Array.isArray(album.tracks) || !album.tracks.every(track => UUID.safeParse(track?.id).success)) {
    throw fail(422, 'Invalid album metadata.');
  }
  return album;
}
const validated = (schema, value) => {
  const result = schema.safeParse(value);
  if (!result.success) throw fail(400, 'Invalid album data.');
  return result.data;
};

export class AlbumStore {
  constructor(dataRoot, sourceStore, journal) {
    this.dataRoot = dataRoot;
    this.root = path.join(dataRoot, 'albums');
    this.sourceStore = sourceStore;
    this.journal = journal;
    this.queue = Promise.resolve();
  }
  folder(id) { return path.join(this.root, validated(UUID, id)); }
  file(id) { return path.join(this.folder(id), 'album.json'); }
  backupFile(id) { return path.join(this.folder(id), 'album.backup.json'); }
  audio(id, trackId) { return path.join(this.folder(id), 'tracks', `${validated(UUID, trackId)}.wav`); }

  async commit(album, options = {}) {
    if (this.journal) {
      const outcome = await this.journal.publish({ primary: this.file(album.id), value: album,
        backup: this.backupFile(album.id), snapshot: { album, checksum: albumChecksum(album) },
        ...options, expectedRevision: options.event?.inputRevision,
        event: { operation: 'album-save', albumId: album.id, outputRevision: album.revision, ...options.event } });
      return outcome.pending ? { ...album, backupPending: true } : album;
    }
    await atomicJson(this.file(album.id), album);
    try {
      const filename = this.backupFile(album.id);
      await guardWorkspacePath(this.dataRoot, filename);
      await atomicJson(filename, { album, checksum: albumChecksum(album) });
      return album;
    } catch (error) {
      console.error('Album committed; recovery snapshot refresh failed:', album.id, error.code);
      return { ...album, backupPending: true };
    }
  }

  async read(id) {
    const filename = this.file(id);
    await guardWorkspacePath(this.dataRoot, filename);
    try { return checkAlbum(JSON.parse(await readFile(filename, 'utf8')), id); }
    catch (error) {
      if (error.code && error.code !== 'ENOENT') {
        if (!['EISDIR', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      }
      const backup = this.backupFile(id);
      await guardWorkspacePath(this.dataRoot, backup);
      let saved;
      try { saved = JSON.parse(await readFile(backup, 'utf8')); }
      catch (backupError) {
        if (error.code === 'ENOENT' && backupError.code === 'ENOENT') throw fail(404, 'Album not found.');
        throw fail(422, 'Album metadata is damaged and no usable recovery snapshot was found.');
      }
      const album = checkAlbum(saved?.album, id);
      if (albumChecksum(album) !== saved.checksum) throw fail(422, 'Album recovery snapshot checksum failed.');
      return { ...album, recovered: true };
    }
  }
  async restore(id, revision) {
    const operation = this.queue.catch(() => {}).then(async () => {
      const { recovered, ...album } = await this.read(id);
      if (!recovered || album.revision !== revision) throw fail(409, 'Album recovery state changed.');
      for (const track of album.tracks) {
        const filename = this.audio(id, track.id);
        await guardWorkspacePath(this.dataRoot, filename);
        if (!(await stat(filename).catch(() => null))?.isFile()) throw fail(422, 'Locked audio snapshot is missing.');
      }
      const filename = this.file(id);
      const damaged = path.join(this.folder(id), `album.damaged-${randomUUID()}.json`);
      await copyFile(filename, damaged, constants.COPYFILE_EXCL).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      return this.commit({ ...album, revision: Math.max(Date.now(), revision + 1) });
    });
    this.queue = operation;
    return operation;
  }
  async transitionNote(id, value) {
    const { note, ...context } = validated(noteRequest, value);
    const album = await this.read(id);
    const tracks = context.roster === 'draft'
      ? (album.draftTracks ?? []).map(track => ({ ...track, id: track.versionId ?? track.takeId })) : album.tracks;
    const index = tracks.findIndex(track => track.id === context.beforeId);
    if (context.revision !== album.revision || index < 0 || tracks[index + 1]?.id !== context.afterId) {
      throw fail(409, 'Album revision or transition changed.');
    }
    const assets = tracks.slice(index, index + 2).map(track => ({
      sourceId: track.sourceId, takeId: track.takeId, versionId: track.versionId ?? null, targetLufs: track.targetLufs ?? null
    }));
    const key = createHash('sha256').update(JSON.stringify({ context, assets })).digest('hex');
    const directory = path.join(this.folder(id), 'listening-notes');
    const filename = path.join(directory, `${key}.json`);
    await guardWorkspacePath(this.dataRoot, filename);
    if (note !== undefined) {
      if (album.recovered) throw fail(409, 'Restore album metadata before saving listening notes.');
      await mkdir(directory, { recursive: true });
      const namedAssets = assets.map((asset, offset) => ({ ...asset, title: tracks[index + offset].title }));
      await atomicJson(filename, { context, assets: namedAssets, note, updatedAt: new Date().toISOString() });
      return { note };
    }
    try { return { note: JSON.parse(await readFile(filename, 'utf8')).note }; }
    catch (error) { if (error.code === 'ENOENT') return { note: '' }; throw error; }
  }
  async listeningHistory(id) {
    const album = await this.read(id);
    const directory = path.join(this.folder(id), 'listening-notes');
    await guardWorkspacePath(this.dataRoot, directory);
    const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const notes = [];
    let unreadable = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      await guardWorkspacePath(this.dataRoot, filename);
      try {
        const saved = JSON.parse(await readFile(filename, 'utf8'));
        if (typeof saved.note !== 'string' || !Number.isSafeInteger(saved.context?.revision)) throw new Error('Invalid note.');
        if (!saved.note.trim()) continue;
        notes.push({ ...saved, stale: saved.context.revision !== album.revision });
      } catch { unreadable++; }
    }
    notes.sort((first, second) => String(second.updatedAt).localeCompare(String(first.updatedAt)));
    return { revision: album.revision, notes, unreadable };
  }

  async qualityProfile(id) {
    const album = await this.read(id);
    const makeRow = async (track, targetType) => {
      const targetId = targetType === 'version' ? track.versionId : track.takeId;
      const base = { title: track.title, sourceId: track.sourceId, targetId, targetType,
        coverage: null, metrics: {}, spectrum: null };
      await guardWorkspacePath(this.dataRoot, this.sourceStore.sourceFile(track.sourceId));
      await guardWorkspacePath(this.dataRoot, this.sourceStore.backupFile(track.sourceId));
      const source = await this.sourceStore.read(track.sourceId);
      const reports = source?.reports.filter(item => item.targetId === targetId && item.targetType === targetType) ?? [];
      for (const item of [...reports].reverse()) {
        const filename = this.sourceStore.reportPath(track.sourceId, item.id);
        await guardWorkspacePath(this.dataRoot, filename);
        const stored = await this.sourceStore.readReport(track.sourceId, item.id).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        const report = stored?.report;
        if (stored?.targetId !== targetId || stored.targetType !== targetType || report?.coverage?.scope !== 'full-file') continue;
        const metrics = Object.fromEntries(['lufs', 'truePeakDb', 'lra', 'crestDb', 'stereoCorrelation'].map(name =>
          [name, { value: report.metrics?.[name] ?? null, provenance: report.provenance?.[name]?.classification ?? 'UNKNOWN' }]));
        return { ...base, reportId: item.id, coverage: report.coverage, metrics, spectrum: report.spectralBalance ?? null };
      }
      return base;
    };
    const locked = [], draft = [];
    for (const track of album.tracks) locked.push(await makeRow(track, 'version'));
    for (const track of album.draftTracks ?? []) draft.push(await makeRow(track, track.versionId ? 'version' : 'take'));
    return { albumId: album.id, revision: album.revision, locked, draft };
  }
  async list() {
    await guardWorkspacePath(this.dataRoot, this.root);
    const files = await readdir(this.root).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return Promise.all(files.filter(id => UUID.safeParse(id).success).map(id => this.read(id)));
  }
  async create(value) {
    const fields = validated(z.strictObject({ title, artist: z.string().max(160).default('') }), value);
    const album = { id: randomUUID(), schemaVersion: 1, revision: 1, ...fields, tracks: [] };
    await guardWorkspacePath(this.dataRoot, this.file(album.id));
    return this.commit(album);
  }
  mutate(id, revision, action) {
    const operation = this.queue.catch(() => {}).then(async () => {
      const current = await this.read(id);
      if (current.recovered) throw fail(409, 'Restore album metadata before editing.');
      if (current.revision !== revision) throw fail(409, 'Album revision conflict.');
      return action(current);
    });
    this.queue = operation;
    return operation;
  }
  async update(id, value) {
    const input = validated(z.strictObject({ title, artist: z.string().max(160), revision: z.number().int(), tracks: z.array(trackEdit).max(50) }), value);
    return this.mutate(id, input.revision, async current => {
      const seen = new Set();
      const tracks = input.tracks.map(edit => {
        const locked = current.tracks.find(track => track.id === edit.id);
        if (!locked || seen.has(edit.id) || (edit.gap && edit.crossfade)) throw fail(400, 'Invalid track order or transition.');
        seen.add(edit.id);
        return { ...locked, ...edit };
      });
      const album = { ...current, title: input.title, artist: input.artist, tracks, revision: current.revision + 1 };
      return this.commit(album);
    });
  }
  async updateDraft(id, value) {
    const input = validated(z.strictObject({ revision: z.number().int().positive(),
      tracks: z.array(z.strictObject({ sourceId: UUID, takeId: UUID, versionId: UUID.optional() })).max(50) }), value);
    return this.mutate(id, input.revision, async current => {
      const seen = new Set();
      const draftTracks = [];
      for (const item of input.tracks) {
        const assetId = item.versionId ?? item.takeId;
        if (seen.has(assetId)) throw fail(400, 'Duplicate draft asset.');
        seen.add(assetId);
        await guardWorkspacePath(this.dataRoot, this.sourceStore.sourceFile(item.sourceId));
        await guardWorkspacePath(this.dataRoot, this.sourceStore.backupFile(item.sourceId));
        const source = await this.sourceStore.read(item.sourceId);
        const take = source?.takes.find(candidate => candidate.id === item.takeId);
        if (!take || take.rejected) throw fail(404, 'Draft take is missing or rejected.');
        const version = item.versionId ? source.versions.find(candidate => candidate.id === item.versionId && candidate.takeId === item.takeId) : null;
        if (item.versionId && !version) throw fail(404, 'Draft version does not belong to the selected take.');
        const metrics = version ? version.metrics : take;
        draftTracks.push({ ...item, title: source.title, takeName: take.name, ...(version ? { versionLabel: version.label } : {}),
          sourceRevision: source.revision, lufs: metrics?.lufs ?? null, truePeakDb: metrics?.truePeakDb ?? null });
      }
      const album = { ...current, draftTracks, revision: current.revision + 1 };
      return this.commit(album);
    });
  }
  async lock(id, value, snapshotId = randomUUID()) {
    const input = validated(z.strictObject({ revision: z.number().int(), sourceRevision: z.number().int(),
      sourceId: UUID, versionId: UUID, title: title.optional(), trackNumber: z.number().int().min(1).max(50).optional() }), value);
    return this.mutate(id, input.revision, current => this.sourceStore.serialize(input.sourceId, async () => {
      if (input.trackNumber !== undefined && current.tracks.some(track => track.trackNumber === input.trackNumber)) {
        throw fail(409, 'Track number is already locked.');
      }
      if (current.tracks.length >= 50) throw fail(429, 'The album supports up to 50 tracks.');
      await guardWorkspacePath(this.dataRoot, this.sourceStore.sourceFile(input.sourceId));
      await guardWorkspacePath(this.dataRoot, this.sourceStore.backupFile(input.sourceId));
      this.sourceStore.assertSettled(input.sourceId);
      const source = await this.sourceStore.read(input.sourceId);
      if (!source || source.revision !== input.sourceRevision || source.approvedVersionId !== input.versionId) {
        throw fail(409, 'The selected version is no longer the approved source master.');
      }
      const version = source.versions.find(item => item.id === input.versionId);
      if (!version) throw fail(404, 'Approved version not found.');
      const track = { id: validated(UUID, snapshotId), title: input.title ?? source.title, sourceId: source.id,
        sourceRevision: source.revision, takeId: version.takeId, versionId: version.id, metrics: version.metrics,
        ...(input.trackNumber !== undefined ? { trackNumber: input.trackNumber } : {}),
        ...adjustment.parse({}) };
      const from = this.sourceStore.versionPath(source.id, version);
      const to = this.audio(id, track.id);
      await guardWorkspacePath(this.dataRoot, from);
      await guardWorkspacePath(this.dataRoot, to);
      const stage = async () => {
        await mkdir(path.dirname(to), { recursive: true });
        await copyFile(from, to, constants.COPYFILE_EXCL);
        await syncFile(to);
        const latest = await this.sourceStore.read(source.id);
        if (latest?.revision !== source.revision) throw fail(409, 'Source changed while locking.');
      };
      const album = { ...current, tracks: [...current.tracks, track], revision: current.revision + 1 };
      if (this.journal) return this.commit(album, { stage, assets: [to], assetHashes: { [to]: version.provenance?.outputSha256 }, rollback: [to],
        event: { operation: 'album-lock', actor: 'local-ui', inputRevision: current.revision,
          sourceId: source.id, sourceRevision: source.revision, versionId: version.id, trackId: track.id } });
      try {
        await stage();
        return await this.commit(album);
      } catch (error) {
        await rm(to, { force: true });
        throw error;
      }
    }));
  }
}

export function albumTimeline(tracks) {
  let cursor = 0;
  return tracks.map((track, index) => {
    const previous = tracks[index - 1];
    const overlap = index ? samples(previous.crossfade) : 0;
    if (overlap && (overlap >= previous.frames || overlap + (index < tracks.length - 1 ? samples(track.crossfade) : 0) >= track.frames)) throw fail(400, 'Crossfade exceeds a track boundary.');
    if (samples(track.fadeIn) + samples(track.fadeOut) > track.frames) throw fail(400, 'Track fades exceed the track duration.');
    const start = cursor + (index ? samples(previous.gap) : 0) - overlap;
    cursor = start + track.frames;
    return { index: index + 1, title: track.title, trackId: track.id, startFrame: start, endFrame: cursor,
      start: start / rate, end: cursor / rate };
  });
}

export async function renderAlbum({ album, scope, workDir, outputPath, format, edition, radio, signal, runFFmpeg, progress, diskStats = statfs }) {
  if (album.recovered) throw fail(409, 'Restore album metadata before exporting.');
  if (album.tracks.some((track, index) => track.trackNumber !== undefined && track.trackNumber !== index + 1)) {
    throw fail(409, 'Complete and order the track sequence before rendering an album with reserved track numbers.');
  }
  if (album.draftTracks?.length) throw fail(409, 'Resolve the draft roster before exporting locked tracks.');
  if (!album.tracks.length) throw fail(400, 'The album has no locked tracks.');
  if (radio !== undefined && edition !== 'radio') throw fail(400, 'Radio configuration requires the Radio edition.');
  const config = edition === 'radio' ? validated(z.strictObject({
    targetLufs: z.union([z.literal(-23), z.literal(-16), z.literal(-14)]).default(-16),
    truePeak: z.union([z.literal(-2), z.literal(-1.5), z.literal(-1)]).default(-1.5),
    steps: z.array(z.unknown()).max(10).default([])
  }), radio ?? {}) : null;
  const radioSteps = config?.steps.length ? normalizeSteps(config.steps) : [];
  const allowedRadio = new Set(['gain', 'highpass', 'lowpass', 'parametricEq', 'lowShelf', 'highShelf', 'compressor', 'limiter', 'deesser']);
  if (radioSteps.some(step => !allowedRadio.has(step.type))) throw fail(400, 'Invalid effect for Radio Edition.');
  if (!['wav24', 'flac'].includes(format) || !['clean', 'radio'].includes(edition)) throw fail(400, 'Unsupported album format or edition.');
  const encoding = masterFormat(format);
  await mkdir(workDir, { recursive: true });
  const disk = await diskStats(workDir);
  const available = disk.bavail * disk.bsize;
  const maxFrames = 2 * 3600 * rate;
  let frames = 0;
  const staged = [];
  for (const [index, track] of album.tracks.entries()) {
    signal.throwIfAborted();
    const sourcePath = scope.audio(album.id, track.id);
    await guardWorkspacePath(scope.dataRoot, sourcePath);
    const source = await quickMetrics(sourcePath, signal);
    if (!source.duration || frames + samples(source.duration) > maxFrames) throw fail(429, 'Album audio exceeds two hours.');
    const estimated = (frames + samples(source.duration)) * 16;
    if (estimated > available * .8) throw fail(429, 'Insufficient workspace disk space.');
    let input = sourcePath;
    if (track.targetLufs !== null) {
      input = path.join(workDir, `master-${index}.wav`);
      await masterAudio({ inputPath: sourcePath, outputPath: input, targetLufs: track.targetLufs,
        truePeak: -1.5, format: 'wavFloat32', signal });
    }
    const pcm = path.join(workDir, `track-${index}.f32`);
    await runFFmpeg(['-n', ...audioInputArgs(input), '-map', '0:a:0', '-vn', '-ar', String(rate), '-ac', '2',
      '-c:a', 'pcm_f32le', '-f', 'f32le', pcm], signal);
    if (input !== sourcePath) await rm(input, { force: true });
    const trackFrames = (await stat(pcm)).size / 8;
    if (!Number.isInteger(trackFrames) || trackFrames <= 0) throw fail(422, 'Invalid staged track audio.');
    frames += trackFrames;
    if (frames > maxFrames) throw fail(429, 'Album audio exceeds two hours.');
    const after = await quickMetrics(pcm, signal, { sampleRate: rate, channels: 2 });
    staged.push({ ...track, before: source, after, pcm, frames: trackFrames });
    progress(5 + (index + 1) / album.tracks.length * 58, `Track ${index + 1}/${album.tracks.length}`);
  }
  const chapters = albumTimeline(staged);
  const filter = [];
  const args = ['-n'];
  for (const [index, track] of staged.entries()) {
    args.push('-f', 'f32le', '-ar', String(rate), '-ac', '2', '-i', track.pcm);
    const effects = [];
    if (track.fadeIn) effects.push(`afade=t=in:ss=0:ns=${samples(track.fadeIn)}`);
    if (track.fadeOut) effects.push(`afade=t=out:ss=${track.frames - samples(track.fadeOut)}:ns=${samples(track.fadeOut)}`);
    if (track.gap && index < staged.length - 1) effects.push(`apad=pad_len=${samples(track.gap)}`);
    filter.push(`[${index}:a]${effects.join(',') || 'anull'}[t${index}]`);
  }
  let mix = 't0';
  for (let index = 1; index < staged.length; index++) {
    const overlap = samples(staged[index - 1].crossfade);
    const transition = overlap ? `acrossfade=ns=${overlap}:c1=tri:c2=tri` : 'concat=n=2:v=0:a=1';
    filter.push(`[${mix}][t${index}]${transition}[m${index}]`);
    mix = `m${index}`;
  }
  const clean = edition === 'radio' ? path.join(workDir, 'clean.wav') : outputPath;
  const cleanEncoding = edition === 'radio' ? masterFormat('wavFloat32') : encoding;
  await runFFmpeg([...args, '-filter_complex_threads', '1', '-filter_complex', filter.join(';'), '-map', `[${mix}]`,
    '-c:a', ...cleanEncoding.codec, '-metadata', `album=${album.title}`, '-metadata', `artist=${album.artist}`,
    '-f', cleanEncoding.extension, clean], signal, { progressStart: 65, progressEnd: 89, duration: chapters.at(-1).end, onProgress: progress });
  let qc, radioReport;
  if (config) {
    const chain = radioSteps.filter(step => step.enabled).map(compileEffect);
    let inputPath = clean;
    if (chain.length) {
      inputPath = path.join(workDir, 'radio-color.wav');
      await runFFmpeg(['-n', ...audioInputArgs(clean), '-map', '0:a:0', '-af', chain.join(','),
        '-c:a', 'pcm_f32le', '-rf64', 'auto', '-f', 'wav', inputPath], signal);
    }
    const initial = path.join(workDir, `radio-initial.${encoding.extension}`);
    const source = await quickMetrics(inputPath, signal);
    const encode = (input, output, db) => runFFmpeg(['-n', ...audioInputArgs(input), '-map', '0:a:0',
      ...(db === undefined ? [] : ['-af', `volume=${db}dB:precision=double`]), ...audioOutputArgs(format), output], signal);
    const measurable = Number.isFinite(source.lufs) && source.lufs > -69;
    const diagnostic = measurable ? await masterAudio({ inputPath, outputPath: initial,
      targetLufs: config.targetLufs, truePeak: config.truePeak, format, signal }) : null;
    if (!measurable) await encode(inputPath, initial);
    const baseline = await quickMetrics(initial, signal);
    const within = metrics => Number.isFinite(metrics.lufs) && Number.isFinite(metrics.truePeakDb)
      && Math.abs(metrics.lufs - config.targetLufs) <= .5 && metrics.truePeakDb <= config.truePeak;
    const gainDb = Number((config.targetLufs - baseline.lufs).toFixed(3));
    let chosen = initial;
    qc = baseline;
    const meetsTarget = within(baseline);
    let correction = { status: meetsTarget ? 'unnecessary' : 'skipped',
      reason: meetsTarget ? null : !measurable || !Number.isFinite(baseline.lufs) || !Number.isFinite(baseline.truePeakDb)
        ? 'No usable loudness or true-peak measurement.'
        : 'Linear correction would exceed 2 dB or the true-peak headroom.' };
    if (measurable && !within(baseline) && Number.isFinite(baseline.lufs) && Number.isFinite(baseline.truePeakDb)
        && Math.abs(gainDb) <= 2 && baseline.truePeakDb + gainDb <= config.truePeak - .1) {
      const candidate = path.join(workDir, `radio-corrected.${encoding.extension}`);
      await encode(initial, candidate, gainDb);
      const candidateQc = await quickMetrics(candidate, signal);
      const layout = await audioMetadata(candidate, signal);
      const accepted = within(candidateQc) && candidateQc.frames === chapters.at(-1).endFrame
        && layout.sampleRate === rate && layout.channels === 2;
      correction = { status: accepted ? 'applied' : 'rejected', gainDb, candidate: candidateQc,
        reason: accepted ? null : 'Candidate failed encoded audio QC or changed frame count/layout.' };
      if (accepted) { chosen = candidate; qc = candidateQc; }
    }
    const layout = await audioMetadata(chosen, signal);
    const valid = within(qc) && qc.frames === chapters.at(-1).endFrame && layout.sampleRate === rate && layout.channels === 2;
    radioReport = { ...config, steps: radioSteps, filterDiagnostic: diagnostic, baseline, correction,
      independentCheck: { ...qc, ...layout, method: 'FFmpeg ebur128, encoded output native decode', withinTarget: valid },
      approvalState: 'audition', validation: valid ? 'TECHNICAL_PASS' : 'TECHNICAL_BLOCK' };
    signal.throwIfAborted();
    await copyFile(chosen, outputPath, constants.COPYFILE_EXCL);
  } else {
    qc = await quickMetrics(outputPath, signal);
  }
  const duration = chapters.at(-1).end;
  if (qc.duration === null || Math.abs(qc.duration - duration) > .02) throw fail(422, 'Album duration differs from its chapter timeline.');
  signal.throwIfAborted();
  return { albumId: album.id, revision: album.revision, format, edition, chapters, qc,
    ...(radioReport ? { radio: radioReport } : {}),
    timelineFrames: chapters.at(-1).endFrame, sampleRate: rate,
    tracks: staged.map(({ id, title, frames, before, after, targetLufs }) => ({ id, title, frames, before, after, targetLufs })) };
}

function assTime(seconds) {
  const ticks = Math.round(seconds * 100);
  const pad = value => String(value).padStart(2, '0');
  return `${Math.floor(ticks / 360000)}:${pad(Math.floor(ticks / 6000) % 60)}:${pad(Math.floor(ticks / 100) % 60)}.${pad(ticks % 100)}`;
}

export async function renderAlbumVideo({ album, report, audioPath, workDir, outputPath, backgroundPath, region, signal, runFFmpeg, progress }) {
  const safeText = value => String(value).replace(/[{}\\\r\n\x00-\x1f]/g, ' ');
  const total = report.chapters.at(-1).end;
  const start = region?.start ?? 0;
  const end = region?.end ?? total;
  if (end > total + .001) throw fail(400, 'Đoạn MP4 vượt thời lượng album.');
  const duration = end - start;
  const relativeChapters = report.chapters.flatMap((chapter, index) => {
    const from = Math.max(start, chapter.start);
    const to = Math.min(end, report.chapters[index + 1]?.start ?? total);
    return to > from ? [{ ...chapter, from: from - start, to: to - start }] : [];
  });
  const captions = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Album,Arial,62,&H00FFFFFF,&H000000FF,&H00202116,&H00000000,1,0,0,0,100,100,0,0,1,1,0,8,160,160,150,1',
    'Style: Track,Arial,46,&H00F2E0AF,&H000000FF,&H00202116,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,160,160,160,1',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    `Dialogue: 0,0:00:00.00,${assTime(duration)},Album,,0,0,0,,${safeText(album.title)}${album.artist ? ' — ' + safeText(album.artist) : ''}`,
    ...relativeChapters.map(chapter => `Dialogue: 0,${assTime(chapter.from)},${assTime(chapter.to)},Track,,0,0,0,,${chapter.index} / ${report.chapters.length}    ${safeText(chapter.title)}`)
  ];
  await writeFile(path.join(workDir, 'album.ass'), captions.join('\n'), { flag: 'wx' });
  const waves = '[0:a]showwaves=s=1480x280:mode=line:colors=0xAFDCF2|0x9BE2BC:rate=24,setpts=PTS-STARTPTS';
  const graph = backgroundPath
    ? `${waves},format=rgba,colorkey=0x000000:0.04:0.12[waves];[1:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1,loop=loop=-1:size=1:start=0,setpts=N/(24*TB),eq=brightness=-0.18[cover];[cover][waves]overlay=x=220:y=400:shortest=1,ass=album.ass[video]`
    : `${waves},format=yuv420p,pad=1920:1080:220:400:color=0x151D29,ass=album.ass[video]`;
  const background = backgroundPath ? ['-protocol_whitelist', 'file', '-format_whitelist', 'png_pipe,jpeg_pipe,webp_pipe,image2', '-i', backgroundPath] : [];
  await runFFmpeg(['-n', ...(region ? ['-ss', String(start)] : []), ...audioInputArgs(audioPath), ...background,
    '-filter_complex', graph,
    '-map', '[video]', '-map', '0:a:0', '-t', String(duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4', outputPath],
  signal, { cwd: workDir, duration, progressStart: 90, progressEnd: 99, onProgress: progress });
}
