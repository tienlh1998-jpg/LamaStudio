import { buildPlan } from './advisor.mjs';
export { buildPlan } from './advisor.mjs';
import { precisionSafety } from './precision-safety.mjs';
import { lstat, realpath, mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { assetId, tools } from './mcp-contract.mjs';
import { effectSchemas, normalizeSteps } from './effect-registry.mjs';

const failure = (status, message) => Object.assign(new Error(message), { status });
const codes = { 400: 'INVALID_INPUT', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND',
  409: 'CONFLICT', 422: 'INVALID_ASSET', 429: 'RESOURCE_LIMIT', 503: 'UNAVAILABLE' };

export async function guardWorkspacePath(root, requested) {
  const relative = path.relative(root, requested);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw failure(403, 'Path outside the workspace.');
  }
  const paths = [root];
  for (const segment of relative.split(path.sep).filter(Boolean)) paths.push(path.join(paths.at(-1), segment));
  for (const item of paths) {
    const info = await lstat(item).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) break;
    if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1) || path.relative(item, await realpath(item)) !== '') {
      throw failure(403, 'Linked or redirected workspace paths are forbidden.');
    }
  }
}

const scope = name => new Set(String(process.env[name] || '').split(',').map(value => value.trim())
  .filter(value => assetId.safeParse(value).success));

export function createMcpService({ dataRoot, sourceStore, projectStore, referenceStore, startAnalysis,
  startVersion, startDifference, albumStore, startAlbum, findJob, describeJob, reconcileJob, processingStatus, adopt, checksum, recoverAdoption, approvalRequests, log }) {
  const sources = scope('LUMA_MCP_SOURCE_IDS');
  const projects = scope('LUMA_MCP_PROJECT_IDS');
  const albums = scope('LUMA_MCP_ALBUM_IDS');
  const references = scope('LUMA_MCP_REFERENCE_IDS');
  const requests = new Map();
  const requestDirectory = path.join(dataRoot, 'audit', 'requests');
  const scopeKey = [sources, projects, albums, references].map(set => [...set].sort());

  async function dispatchOnce(name, args, fingerprint) {
    const id = createHash('sha256').update(args.requestId).digest('hex');
    const file = path.join(requestDirectory, `${id}.json`);
    const temporary = path.join(requestDirectory, `${id}.${randomUUID()}.part`);
    try {
      await guardWorkspacePath(dataRoot, file);
      await mkdir(requestDirectory, { recursive: true });
      try {
        await writeFile(file, JSON.stringify({ fingerprint, state: 'started' }), { flag: 'wx', flush: true });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const existing = JSON.parse(await readFile(file, 'utf8'));
        if (existing.fingerprint !== fingerprint) throw failure(409, 'Request ID already exists with different arguments or scope.');
        if (existing.state !== 'returned') {
          if (name === 'adopt_approved_version') {
            const asset = await recoverAdoption(args);
            if (asset) return { asset };
          }
          throw failure(409, 'Request outcome is unresolved. Reconcile the workspace before creating a new request.');
        }
        if (existing.output.job?.id) {
          const job = await findJob(existing.output.job.id);
          if (!job) throw failure(409, 'The recorded job is unavailable. Reconcile the workspace before retrying.');
          const { result, ...status } = describeJob(job);
          return { job: status };
        }
        return existing.output;
      }
    } catch (error) {
      if (error.status) throw error;
      throw failure(503, 'The request journal is unavailable. Processing was not started by this call.');
    }
    try { await log({ actor: 'local-mcp', tool: name, stage: 'request-recorded', input: args }); }
    catch { throw failure(503, 'The audit intent could not be recorded. Processing was not started by this call.'); }
    let output;
    try {
      output = await invoke(name, args);
      await recordOutcome(name, args, output);
      await writeFile(temporary, JSON.stringify({ fingerprint, state: 'returned', output }), { flag: 'wx', flush: true });
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      if (output?.job?.id) await reconcileJob(output.job.id).catch(() => {});
      if (error.status && !output) throw error;
      throw failure(503, 'Processing was called but the result could not be recorded. Reconcile the workspace before retrying.');
    }
    return output;
  }

  async function readSource(id) {
    if (!sources.has(id)) throw failure(403, 'Source outside the configured scope.');
    await guardWorkspacePath(dataRoot, sourceStore.sourceFile(id));
    await guardWorkspacePath(dataRoot, sourceStore.backupFile(id));
    const record = await sourceStore.read(id);
    if (!record) throw failure(404, 'Source not found.');
    return record;
  }
  async function readProject(id) {
    if (!projects.has(id)) throw failure(403, 'Project outside the configured scope.');
    const folder = projectStore.folder(id);
    await guardWorkspacePath(dataRoot, path.join(folder, 'current.json'));
    await guardWorkspacePath(dataRoot, path.join(folder, 'backups'));
    for (const name of await projectStore.backupNames(id)) {
      await guardWorkspacePath(dataRoot, path.join(folder, 'backups', name));
    }
    const record = await projectStore.read(id);
    if (!record) throw failure(404, 'Project not found.');
    return record;
  }
  const publicAsset = ({ file, path: absolutePath, ...asset }) => asset;
  const sourceSummary = record => ({
    id: record.id, title: record.title, revision: record.revision, approvedVersionId: record.approvedVersionId,
    takeCount: record.takes.length, versionCount: record.versions.length
  });
  const resolveAsset = (record, type, id) => {
    const items = type === 'take' ? record.takes : record.versions;
    const asset = items.find(item => item.id === id);
    if (!asset) throw failure(404, 'Audio asset not found in this source.');
    return asset;
  };
  async function assetPath(record, type, id) {
    const asset = resolveAsset(record, type, id);
    const filename = type === 'take' ? sourceStore.takePath(record.id, asset) : sourceStore.versionPath(record.id, asset);
    await guardWorkspacePath(dataRoot, filename);
    const info = await lstat(filename).catch(error => {
      if (error.code === 'ENOENT') throw failure(404, 'Audio file not found.');
      throw error;
    });
    if (!info.isFile() || info.size > 512 * 1024 * 1024 || info.nlink !== 1) throw failure(422, 'Audio asset is not a supported regular file.');
    return filename;
  }
  async function report(record, id) {
    if (!record.reports.some(item => item.id === id)) throw failure(404, 'Report not found in this source.');
    const filename = sourceStore.reportPath(record.id, id);
    await guardWorkspacePath(dataRoot, filename);
    const info = await lstat(filename);
    if (!info.isFile() || info.nlink !== 1 || info.size > 4_000_000) throw failure(422, 'Invalid report file.');
    const stored = await sourceStore.readReport(record.id, id);
    const { spectrogram, ...value } = stored.report ?? stored;
    return value;
  }
  const checkRevision = (record, revision) => {
    if (record.revision !== revision) throw failure(409, 'Source revision conflict.');
  };
  const owners = path.join(dataRoot, 'audit', 'job-scope');
  const ownerFile = id => path.join(owners, `${id}.json`);
  const register = async (value, args) => {
    const filename = ownerFile(value.id);
    try {
      await guardWorkspacePath(dataRoot, filename);
      await mkdir(owners, { recursive: true });
      await writeFile(filename, JSON.stringify({ scopeKey, sourceId: args.sourceId ?? null,
        albumId: args.albumId ?? null, revision: args.revision ?? null, requestId: args.requestId ?? null }),
      { flag: 'wx', flush: true });
    } catch {
      await reconcileJob(value.id).catch(() => {});
      throw failure(503, 'The job started but its MCP scope could not be recorded. Reconcile via the local application.');
    }
    return { job: value };
  };
  async function invoke(name, args) {
    if (name === 'get_capabilities') return { transport: 'stdio', tools: Object.keys(tools),
      approvals: 'source workspace', scope: { sources: sources.size, projects: projects.size, references: references.size, albums: albums.size } };
    if (name === 'get_app_status') return processingStatus();
    if (name === 'list_effects') return { effects: effectSchemas() };
    if (name === 'get_effect_schema') {
      const effect = effectSchemas().find(item => item.type === args.type);
      if (!effect) throw failure(404, 'Effect not found.');
      return { effect };
    }
    if (name === 'analyze_filter_safety') {
      const precision = normalizeSteps(args.steps).filter(step => step.enabled && step.type === 'precisionTonalRepair');
      return { effects: precision.map(step => ({ step, safety: precisionSafety(step, args.sampleRate) })) };
    }
    if (name === 'validate_effect_chain') return { steps: normalizeSteps(args.steps) };
    if (name === 'list_albums') return { albums: await Promise.all([...albums].map(id => albumStore.read(id))) };
    if (name === 'get_album' || name === 'render_album') {
      if (!albums.has(args.albumId)) throw failure(403, 'Album outside the configured scope.');
      const album = await albumStore.read(args.albumId);
      if (name === 'get_album') return { album };
      for (const track of album.tracks) await guardWorkspacePath(dataRoot, albumStore.audio(album.id, track.id));
      await guardWorkspacePath(dataRoot, path.join(dataRoot, 'jobs'));
      return register(await startAlbum(album.id, args), args);
    }
    if (name === 'list_projects') {
      const entries = await Promise.all([...projects].map(id => readProject(id).catch(error => {
        if (error.status === 404) return null;
        throw error;
      })));
      return { projects: entries.filter(Boolean).map(({ project, revision }) => ({ id: project.id, title: project.title, revision })) };
    }
    if (name === 'get_project') return { project: await readProject(args.projectId) };
    if (name === 'list_sources') return { sources: (await Promise.all([...sources].map(id => readSource(id).catch(error => {
      if (error.status === 404) return null;
      throw error;
    })))).filter(Boolean).map(sourceSummary) };
    if (args.jobId) {
      const filename = ownerFile(args.jobId);
      await guardWorkspacePath(dataRoot, filename);
      const ownership = await readFile(filename, 'utf8').then(JSON.parse).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw failure(503, 'The job scope record is unavailable.');
      });
      const job = ownership && JSON.stringify(ownership.scopeKey) === JSON.stringify(scopeKey) && await findJob(args.jobId);
      if (!job) throw failure(404, 'MCP job not found.');
      if (name === 'cancel_job' && job.state === 'running') job.controller.abort();
      const { result, error, message, ...status } = describeJob(job);
      if (name !== 'get_job_result') return { job: status };
      const safeResult = result?.version ? { ...result, version: publicAsset(result.version) }
        : result?.report ? { ...result, report: { ...result.report, spectrogram: undefined } } : result;
      return { job: { ...status, result: safeResult, ...(error ? { error: 'Audio processing failed or was cancelled.' } : {}) } };
    }
    const record = await readSource(args.sourceId);
    if (args.revision !== undefined) checkRevision(record, args.revision);
    if (name === 'get_source') return { source: { ...sourceSummary(record), reports: record.reports.map(publicAsset) } };
    if (name === 'list_takes') return { takes: record.takes.map(publicAsset) };
    if (name === 'list_versions') return { versions: record.versions.map(publicAsset) };
    if (name === 'get_audio_report') return { report: await report(record, args.reportId) };
    if (name === 'create_processing_plan') {
      resolveAsset(record, 'take', args.takeId);
      if (!record.reports.some(item => item.id === args.reportId && item.targetType === 'take' && item.targetId === args.takeId)) {
        throw failure(404, 'The selected report does not describe this take.');
      }
      return { plan: buildPlan(args, await report(record, args.reportId)) };
    }
    if (name === 'generate_difference_signal') {
      const version = resolveAsset(record, 'version', args.versionId);
      await assetPath(record, 'version', args.versionId);
      await assetPath(record, 'take', version.takeId);
      await guardWorkspacePath(dataRoot, path.join(dataRoot, 'jobs'));
      return register(await startDifference(record.id, args), args);
    }
    if (name === 'compare_versions') {
      const first = resolveAsset(record, 'version', args.versionId);
      const second = resolveAsset(record, 'version', args.otherVersionId);
      if (first.takeId !== second.takeId) throw failure(400, 'Versions must share a take.');
      return { before: first.metrics, after: second.metrics, takeId: first.takeId };
    }
    if (['request_version_approval', 'get_approval_status', 'adopt_approved_version'].includes(name)) {
      resolveAsset(record, 'version', args.versionId);
      const approved = record.approvedVersionId === args.versionId;
      if (name !== 'adopt_approved_version') {
        if (name === 'request_version_approval' && !approved) {
          await approvalRequests.set(record.id, args.versionId);
        }
        return { approved, state: approved ? 'approved' : 'requires_manual_approval',
          requestedAt: approved ? null : await approvalRequests.get(record.id, args.versionId),
          sourceId: record.id, versionId: args.versionId, workspace: 'Nguồn nhạc → Xử lý & Version' };
      }
      if (!approved) throw failure(409, 'The user has not approved this version.');
      return sourceStore.serialize(record.id, async () => {
        sourceStore.assertSettled(record.id);
        const current = await readSource(record.id);
        checkRevision(current, args.revision);
        const filename = await assetPath(current, 'version', args.versionId);
        await guardWorkspacePath(dataRoot, path.join(dataRoot, 'media'));
        const assetId = randomUUID();
        await log({ actor: 'local-mcp', tool: name, stage: 'asset-intent', sourceId: current.id,
          revision: current.revision, versionId: args.versionId, requestId: args.requestId, assetId,
          sha256: await checksum(filename) });
        const asset = await adopt(filename, current.title, assetId, { actor: 'local-mcp', operation: name,
          requestId: args.requestId, sourceId: current.id, versionId: args.versionId, inputRevision: current.revision });
        if (asset.reconciliationRequired) throw failure(503, 'Adoption committed and is awaiting durable reconciliation.');
        return { asset };
      });
    }
    if (['render_preview', 'render_version'].includes(name)) {
      await assetPath(record, 'take', args.takeId);
      const steps = normalizeSteps(args.steps);
      for (const step of steps) {
        if (step.enabled && step.type === 'matchEq') {
          if (!references.has(step.profileId)) throw failure(403, 'Reference profile outside the configured scope.');
          await guardWorkspacePath(dataRoot, referenceStore.file(step.profileId));
        }
      }
      for (const filename of [path.join(sourceStore.folder(record.id), 'tmp'), path.join(sourceStore.folder(record.id), 'versions'),
        path.join(dataRoot, 'jobs')]) await guardWorkspacePath(dataRoot, filename);
      return register(await startVersion(record.id, { ...args, steps, preview: args.region }), args);
    }
    await assetPath(record, args.targetType, args.targetId);
    for (const folder of ['reports', 'tmp']) await guardWorkspacePath(dataRoot, path.join(sourceStore.folder(record.id), folder));
    return register(await startAnalysis(record.id, args), args);
  }

  const recordOutcome = (name, args, output) => log({ actor: 'local-mcp', tool: name, status: 200,
    sourceId: args.sourceId, jobId: output.job?.id, input: args, decision: output.plan?.decision, evidence: output.plan?.evidence,
    result: { job: output.job?.state, versionId: output.job?.result?.version?.id ?? output.versionId,
      assetId: output.asset?.id, reportId: output.job?.result?.reportId, approved: output.approved } });

  return async function handle(header, body) {
    let name;
    const configured = process.env.LUMA_MCP_TOKEN || '';
    const supplied = Buffer.from(header || '');
    const expected = Buffer.from(`Bearer ${configured}`);
    try {
      if (configured.length < 32 || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        throw failure(401, 'MCP authentication required.');
      }
      name = body?.name;
      if (!Object.hasOwn(tools, name)) throw failure(404, 'Unknown tool.');
      const parsed = z.strictObject(tools[name][1]).safeParse(body.args);
      if (!parsed.success) throw failure(400, 'Invalid tool arguments.');
      const args = parsed.data;
      let output;
      if (args.requestId) {
        const { requestId, ...parameters } = args;
        const fingerprint = createHash('sha256').update(JSON.stringify([name, parameters, scopeKey])).digest('hex');
        let entry = requests.get(requestId);
        if (!entry) {
          if (requests.size >= 200) throw failure(429, 'Too many concurrent request IDs.');
          entry = { fingerprint, pending: dispatchOnce(name, args, fingerprint) };
          requests.set(requestId, entry);
        } else if (entry.fingerprint !== fingerprint) throw failure(409, 'Request ID already exists with different arguments.');
        try { output = await entry.pending; }
        finally { if (requests.get(requestId) === entry) requests.delete(requestId); }
      } else {
        output = await invoke(name, args);
        try { await recordOutcome(name, args, output); }
        catch {
          if (output?.job?.id) await reconcileJob(output.job.id).catch(() => {});
          throw failure(503, 'Audit is unavailable. Check the local workspace before repeating this operation.');
        }
      }
      return { status: 200, output };
    } catch (error) {
      const status = codes[error.status] ? error.status : 500;
      if (status !== 401) await log({ actor: 'local-mcp', tool: name, status }).catch(error => console.error('Audit write failed:', error.code));
      return { status, output: { code: codes[status] || 'INTERNAL_ERROR',
        error: status === 500 ? 'Local processing service failed.' : error.message } };
    }
  };
}
