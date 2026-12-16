import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { AlbumStore } from '../backend/album-studio.mjs';
import { SourceStore } from '../backend/source-store.mjs';
import { guardWorkspacePath } from '../backend/mcp-service.mjs';
import { runFFmpeg } from '../backend/render.mjs';
import { createProject } from '../src/store.js';

async function freePort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  listener.close();
  await once(listener, 'close');
  return port;
}

test('stdio tools use the running audio service and enforce scope, approval and revisions', { timeout: 65000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'lama-mcp-'));
  const store = new SourceStore(root);
  const source = await store.create({ title: 'MCP integration' });
  const outside = await store.create({ title: 'Private source' });
  const album = await new AlbumStore(root, store).create({ title: 'Fixture album' });
  const allocation = await store.allocateTake(source.id, '.wav');
  await mkdir(path.dirname(allocation.path), { recursive: true });
  await runFFmpeg(['-f', 'lavfi', '-i', 'sine=f=440:r=16000:d=15', allocation.path]);
  const record = await store.addTake(source.id, { id: allocation.takeId, file: allocation.relativeFile, name: 'fixture.wav', type: 'audio/wav' });
  const port = await freePort();
  const token = randomBytes(32).toString('hex');
  const env = { ...process.env, PORT: String(port), LUMA_MCP_PORT: String(port), LUMA_DATA_DIR: root,
    LUMA_CONFIG_DIR: path.join(root, 'config'), LUMA_MCP_TOKEN: token, LUMA_MCP_SOURCE_IDS: source.id, LUMA_MCP_ALBUM_IDS: album.id };
  const child = spawn(process.execPath, ['server.mjs'], { env, stdio: 'ignore', windowsHide: true });
  const exited = once(child, 'exit');
  const client = new Client({ name: 'lama-test', version: '1.0.0' });
  t.after(async () => {
    await client.close().catch(() => {});
    child.kill();
    await exited;
    await rm(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await fetch(`${origin}/api/health`).then(response => response.ok).catch(() => false)) break;
    if (attempt === 99) throw new Error('Test app failed to start.');
    await delay(45);
  }
  if (process.platform === 'win32') {
    const competing = spawn(process.execPath, ['server.mjs'], { env: { ...env, PORT: String(await freePort()) },
      stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    const output = [];
    competing.stderr.on('data', chunk => output.push(chunk));
    const [code] = await once(competing, 'exit');
    assert.equal(code, 1);
    assert.match(Buffer.concat(output).toString(), /already owns this data directory/);
  }
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['backend/mcp-server.mjs'], env
  }));
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'render_preview'));
  const call = async (name, args) => client.callTool({ name, arguments: args });
  const value = async (name, args) => {
    const response = await call(name, args);
    assert.equal(response.isError, false, JSON.stringify(response.structuredContent));
    return response.structuredContent;
  };
  const wait = async jobId => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { job } = await value('get_job_result', { jobId });
      if (job.state !== 'running') return job;
      await delay(45);
    }
    throw new Error('Audio job timed out.');
  };
  const precision = [{ type: 'precisionTonalRepair', frequency: 440, q: 200, gain: -3 }];
  assert.equal((await value('validate_effect_chain', { steps: precision })).steps[0].q, 200);
  assert.equal((await call('validate_effect_chain', { steps: [{ ...precision[0], q: 201 }] })).isError, true);
  assert.equal((await value('analyze_filter_safety', { steps: precision, sampleRate: 16000 })).effects.length, 1);
  assert.deepEqual((await value('list_sources', {})).sources.map(item => item.id), [source.id]);
  assert.equal((await call('get_source', { sourceId: outside.id })).structuredContent.code, 'FORBIDDEN');
  assert.equal((await call('get_source', { sourceId: '../private' })).isError, true);
  assert.equal((await call('get_job_status', { jobId: randomUUID() })).structuredContent.code, 'NOT_FOUND');
  assert.equal((await fetch(`${origin}/api/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"list_sources","args":{}}'
  })).status, 401);
  assert.equal((await fetch(`${origin}/api/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + '0'.repeat(token.length) },
    body: '{"name":"list_sources","args":{}}'
  })).status, 401);

  const takeId = allocation.takeId;
  const input = { sourceId: source.id, takeId, revision: record.revision, steps: [{ type: 'gain', gain: -3 }] };
  assert.equal((await call('render_version', { ...input, revision: 999 })).structuredContent.code, 'CONFLICT');
  const previewArgs = { ...input, region: { start: 1, end: 4 }, requestId: randomUUID() };
  const [first, second] = await Promise.all([value('render_preview', previewArgs), value('render_preview', previewArgs)]);
  assert.equal(first.job.id, second.job.id);
  assert.equal((await call('render_preview', { ...previewArgs, region: { start: 2, end: 4 } })).structuredContent.code, 'CONFLICT');
  const preview = await wait(first.job.id);
  assert.equal(preview.state, 'done', JSON.stringify(preview));
  assert.ok(Math.abs(preview.result.after.lufs - preview.result.before.lufs + 3) < .2);
  assert.equal((await fetch(origin + preview.result.previewUrl)).headers.get('content-type'), 'audio/wav');

  const analysis = { sourceId: source.id, revision: record.revision, targetType: 'take', targetId: takeId };
  const { job: cancelled } = await value('analyze_audio', analysis);
  await value('cancel_job', { jobId: cancelled.id });
  assert.equal((await wait(cancelled.id)).state, 'cancelled');

  const originalAudio = await readFile(allocation.path);
  const analyzed = await wait((await value('analyze_audio', { ...analysis, tonal: true })).job.id);
  assert.equal(analyzed.state, 'done', JSON.stringify(analyzed));
  const analysisRevision = (await value('get_source', { sourceId: source.id })).source.revision;
  const { plan } = await value('create_processing_plan', { sourceId: source.id, takeId, revision: analysisRevision,
    reportId: analyzed.result.reportId, intent: 'Evaluate an optional narrow tonal trial' });
  assert.deepEqual(plan.defaultEffectChain, []);
  assert.ok(plan.optionalTrialChain.length, JSON.stringify(plan));
  const { steps } = await value('validate_effect_chain', { steps: plan.optionalTrialChain });
  assert.ok((await value('analyze_filter_safety', { steps, sampleRate: 16000 })).effects.length);
  const trial = { ...input, revision: analysisRevision, steps };
  const auditioned = await wait((await value('render_preview', { ...trial, region: { start: 1, end: 4 } })).job.id);
  assert.equal(auditioned.state, 'done');
  assert.equal((await fetch(origin + auditioned.result.originalUrl)).status, 200);
  assert.equal((await fetch(origin + auditioned.result.previewUrl)).status, 200);
  const { job: render } = await value('render_version', trial);
  const actual = await wait(render.id);
  assert.equal(actual.state, 'done', JSON.stringify(actual));
  const versionId = actual.result.version.id;
  const version = { sourceId: source.id, versionId };
  const committed = (await value('get_source', { sourceId: source.id })).source;
  const delta = await wait((await value('generate_difference_signal', { ...version, revision: committed.revision })).job.id);
  assert.equal(delta.state, 'done', JSON.stringify(delta));
  assert.deepEqual(await readFile(allocation.path), originalAudio);
  const exportPath = `${origin}/api/sources/${source.id}/versions/${versionId}/export`;
  assert.equal((await fetch(exportPath + '/audio')).status, 409);
  assert.equal((await value('request_version_approval', version)).approved, false);
  const uncheckedAdopt = await fetch(`${origin}/api/sources/${source.id}/adopt`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versionId })
  });
  assert.equal(uncheckedAdopt.status, 409);
  const pending = await fetch(`${origin}/api/sources/${source.id}`).then(response => response.json());
  assert.deepEqual(pending.pendingVersionApprovals, [versionId]);
  const adopt = { ...version, revision: committed.revision, requestId: randomUUID() };
  assert.equal((await call('adopt_approved_version', adopt)).structuredContent.code, 'CONFLICT');
  const approvalUrl = `${origin}/api/sources/${source.id}/versions/${versionId}/approve`;
  for (const [body, status] of [[{}, 400], [{ expectedRevision: committed.revision - 1 }, 409]]) {
    const response = await fetch(approvalUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.status, status);
    assert.equal((await value('get_approval_status', version)).approved, false);
  }
  const approved = await fetch(`${origin}/api/sources/${source.id}/versions/${versionId}/approve`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: committed.revision })
  }).then(response => response.json());
  assert.equal((await value('get_approval_status', version)).approved, true);
  const exported = await fetch(exportPath + '/audio');
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition'), /attachment/);
  const exportChain = await fetch(exportPath + '/chain').then(response => response.json());
  assert.equal(exportChain.versionId, versionId);
  assert.equal(exportChain.takeId, allocation.takeId);
  assert.equal(exportChain.sha256, createHash('sha256').update(Buffer.from(await exported.arrayBuffer())).digest('hex'));
  const approvedAdopt = { ...adopt, revision: approved.revision, requestId: randomUUID() };
  const adopted = await value('adopt_approved_version', approvedAdopt);
  assert.ok(adopted.asset.id);
  const lockedResponse = await fetch(`${origin}/api/albums/${album.id}/lock`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: album.revision, sourceId: source.id, sourceRevision: approved.revision, versionId })
  });
  const locked = await lockedResponse.json();
  assert.equal(lockedResponse.status, 201, JSON.stringify(locked));
  assert.equal((await value('get_album', { albumId: album.id })).album.tracks[0].versionId, versionId);
  const { job: albumJob } = await value('render_album', { albumId: album.id, revision: locked.revision, format: 'flac', edition: 'radio', videoPreview: { start: 10, end: 13 } });
  const radio = await wait(albumJob.id);
  assert.equal(radio.state, 'done', JSON.stringify(radio));
  assert.equal(radio.result.report.chapters.length, 1);
  assert.deepEqual(radio.result.report.videoPreview, { start: 10, end: 13 });
  assert.equal((await fetch(origin + radio.result.videoPreviewUrl)).headers.get('content-type'), 'video/mp4');
  assert.equal((await fetch(origin + radio.result.audioUrl)).headers.get('content-type'), 'audio/flac');
  assert.equal(radio.result.report.radio.validation, 'TECHNICAL_PASS');
  const final = `${origin}/api/jobs/${albumJob.id}/album/final`;
  const approveRadio = () => fetch(`${origin}/api/jobs/${albumJob.id}/album/approve`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true })
  });
  assert.equal((await fetch(final)).status, 409);
  const auditFile = path.join(root, 'audit', 'operations.jsonl');
  await rename(auditFile, auditFile + '.backup');
  await mkdir(auditFile);
  try {
    assert.equal((await approveRadio()).ok, false);
    assert.equal((await fetch(final)).status, 409);
  } finally {
    await rm(auditFile, { recursive: true });
    await rename(auditFile + '.backup', auditFile);
  }
  const radioApproval = await approveRadio();
  assert.equal(radioApproval.status, 200, await radioApproval.clone().text());
  const { approval } = await radioApproval.json();
  const approvedQc = await fetch(origin + radio.result.reportUrl).then(response => response.json());
  assert.equal(approvedQc.radio.approvalState, 'approved');
  assert.equal(approvedQc.radio.approval.sha256, approval.sha256);
  const finalResponse = await fetch(final);
  assert.equal(finalResponse.status, 200);
  assert.equal(createHash('sha256').update(Buffer.from(await finalResponse.arrayBuffer())).digest('hex'), approval.sha256);
  const secondLock = await fetch(`${origin}/api/albums/${album.id}/lock`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: locked.revision, sourceId: source.id, sourceRevision: approved.revision, versionId })
  });
  assert.equal(secondLock.status, 201);
  const pair = await secondLock.json();
  const versionRevision = (await value('get_source', { sourceId: source.id })).source.revision;
  const measuredVersion = await wait((await value('generate_qc_report', { sourceId: source.id, revision: versionRevision,
    targetType: 'version', targetId: versionId })).job.id);
  assert.equal(measuredVersion.state, 'done');
  const albumProfile = await fetch(`${origin}/api/albums/${album.id}/quality-profile`).then(response => response.json());
  assert.equal(albumProfile.locked.length, 2);
  for (const row of albumProfile.locked) {
    assert.equal(row.targetId, versionId);
    assert.equal(row.coverage.scope, 'full-file');
    assert.equal(row.metrics.lufs.provenance, 'MEASURED');
    assert.ok(row.spectrum.fractions.length > 0);
  }
  const noteArgs = { revision: pair.revision, roster: 'locked', beforeId: pair.tracks[0].id,
    afterId: pair.tracks[1].id, settings: [0.5, 0, 0, 0], mono: true, matched: false };
  const note = extra => fetch(`${origin}/api/albums/${album.id}/listening-note`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...noteArgs, ...extra })
  });
  assert.equal((await note({ note: 'Independent QA' })).status, 200);
  const transition = await fetch(`${origin}/api/albums/${album.id}/transition`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: pair.revision, beforeId: pair.tracks[0].id, afterId: pair.tracks[1].id })
  });
  assert.equal(transition.status, 202);
  let previewJob = await transition.json();
  for (let attempt = 0; attempt < 150 && previewJob.state === 'running'; attempt++) {
    await delay(40);
    previewJob = await fetch(`${origin}/api/jobs/${previewJob.id}`).then(r => r.json());
  }
  assert.equal(previewJob.state, 'done', JSON.stringify(previewJob));
  for (const clip of previewJob.result.clips) {
    const response = await fetch(origin + clip.url);
    assert.equal(response.headers.get('content-type'), 'audio/wav');
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
  }
  const interruptedArgs = { albumId: album.id, revision: pair.revision, format: 'wav24', edition: 'clean',
    video: true, requestId: randomUUID() };
  for (let round = 0; round < 3; round++) {
    const burst = await Promise.all(Array.from({ length: 3 }, () =>
      call('render_album', { ...interruptedArgs, requestId: randomUUID() })));
    const admitted = burst.filter(item => !item.isError);
    assert.equal(admitted.length, 1);
    assert.ok(burst.filter(item => item.isError).every(item => item.structuredContent.code === 'CONFLICT'));
    const cancelledAlbum = admitted[0].structuredContent.job;
    await value('cancel_job', { jobId: cancelledAlbum.id });
    assert.equal((await wait(cancelledAlbum.id)).state, 'cancelled');
    assert.equal((await fetch(`${origin}/api/jobs/${cancelledAlbum.id}/album/video`)).status, 404);
    await assert.rejects(readdir(path.join(root, 'jobs', cancelledAlbum.id)), { code: 'ENOENT' });
  }
  const failedTerminal = (await value('render_album', { ...interruptedArgs, requestId: randomUUID() })).job;
  const jobRecord = path.join(root, 'job-lifecycle', `${failedTerminal.id}.json`);
  await rename(jobRecord, jobRecord + '.backup');
  await mkdir(jobRecord);
  const uncommitted = await wait(failedTerminal.id);
  assert.equal(uncommitted.state, 'reconciliation_required');
  assert.equal(uncommitted.result, undefined);
  assert.equal((await fetch(`${origin}/api/jobs/${failedTerminal.id}/album/audio`)).status, 404);
  await rm(jobRecord, { recursive: true });
  await rename(jobRecord + '.backup', jobRecord);
  const incomplete = path.join(root, 'jobs', failedTerminal.id, 'work');
  const quarantined = path.join(root, 'jobs', failedTerminal.id, 'album.wav');
  const quarantinedHash = createHash('sha256').update(await readFile(quarantined)).digest('hex');
  await mkdir(incomplete);
  await writeFile(path.join(incomplete, 'partial.tmp'), 'incomplete QA staging');
  const discarded = await fetch(`${origin}/api/jobs/${failedTerminal.id}/album/discard-work`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true })
  });
  assert.equal(discarded.status, 200);
  await assert.rejects(readFile(path.join(incomplete, 'partial.tmp')), { code: 'ENOENT' });
  assert.equal(createHash('sha256').update(await readFile(quarantined)).digest('hex'), quarantinedHash);
  const scopeDirectory = path.join(root, 'audit', 'job-scope');
  const lifecycle = path.join(root, 'job-lifecycle');
  const existingJobs = new Set(await readdir(lifecycle));
  const missingScopeArgs = { ...interruptedArgs, video: false, requestId: randomUUID() };
  await rename(scopeDirectory, scopeDirectory + '.backup');
  await writeFile(scopeDirectory, 'QA scope storage unavailable');
  try {
    assert.equal((await call('render_album', missingScopeArgs)).structuredContent.code, 'UNAVAILABLE');
  } finally {
    await rm(scopeDirectory);
    await rename(scopeDirectory + '.backup', scopeDirectory);
  }
  const newJobs = (await readdir(lifecycle)).filter(file => file.endsWith('.json') && !existingJobs.has(file));
  assert.equal(newJobs.length, 1);
  const missingScopeId = path.basename(newJobs[0], '.json');
  const missingScopeJob = await fetch(`${origin}/api/jobs/${missingScopeId}`).then(response => response.json());
  assert.equal(missingScopeJob.state, 'reconciliation_required');
  assert.equal((await call('render_album', missingScopeArgs)).structuredContent.code, 'CONFLICT');
  for (let attempt = 0; attempt < 100; attempt++) {
    const health = await fetch(origin + '/api/health').then(response => response.json());
    if (!health.activeJob) break;
    await delay(50);
  }
  assert.equal((await fetch(`${origin}/api/jobs/${missingScopeId}/album/audio`)).status, 404);
  const upload = await fetch(origin + '/api/media', { method: 'POST', headers: {
    'Content-Type': 'audio/wav', 'X-File-Name': 'fixture.wav'
  }, body: await readFile(allocation.path) });
  assert.equal(upload.status, 201);
  const media = await upload.json();
  const videoProject = { ...createProject({ title: 'Karaoke recovery', mode: 'karaoke' }), audioAsset: media.id, duration: 1 };
  const savedProject = await fetch(origin + '/api/projects', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: videoProject, reason: 'manual' })
  }).then(response => response.json());
  assert.ok(savedProject.revision, JSON.stringify(savedProject));
  const pack = await fetch(`${origin}/api/projects/${videoProject.id}/package?revision=${savedProject.revision}`);
  assert.equal(pack.status, 200);
  const importedResponse = await fetch(origin + '/api/projects/import', {
    method: 'POST', headers: { 'content-type': 'application/zip' }, body: await pack.arrayBuffer()
  });
  assert.equal(importedResponse.status, 201, await importedResponse.clone().text());
  const importedProject = (await importedResponse.json()).project;
  assert.notEqual(importedProject.id, videoProject.id);
  assert.notEqual(importedProject.audioAsset, videoProject.audioAsset);
  const importedMedia = `${origin}/api/media/${importedProject.audioAsset}`;
  assert.deepEqual(Buffer.from(await fetch(importedMedia).then(response => response.arrayBuffer())), originalAudio);
  const exportResponse = await fetch(origin + '/api/export', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project: videoProject, resolution: 360 }) });
  assert.equal(exportResponse.status, 202, await exportResponse.clone().text());
  let karaoke = await exportResponse.json();
  for (let attempt = 0; karaoke.state === 'running' && attempt < 200; attempt++) {
    await delay(50);
    karaoke = await fetch(`${origin}/api/jobs/${karaoke.id}`).then(response => response.json());
  }
  assert.equal(karaoke.state, 'done', JSON.stringify(karaoke));
  const karaokeUrl = `${origin}/api/jobs/${karaoke.id}/download`;
  const karaokeBytes = Buffer.from(await fetch(karaokeUrl).then(response => response.arrayBuffer()));
  assert.equal(karaokeBytes.toString('ascii', 4, 8), 'ftyp');
  const interrupted = (await value('render_album', interruptedArgs)).job;
  assert.equal(interrupted.state, 'running');
  const audit = (await readFile(path.join(root, 'audit', 'operations.jsonl'), 'utf8')).trim().split(/\r?\n/).map(JSON.parse);
  assert.ok(audit.some(event => event.tool === 'render_version' && event.actor === 'local-mcp'));
  assert.ok(audit.some(event => event.operation === 'render-version' && event.sourceSha256 && event.outputSha256));
  assert.ok(audit.some(event => event.operation === 'manual-approval' && event.versionId === versionId));
  assert.ok(audit.some(event => event.stage === 'asset-intent' && event.assetId === adopted.asset.id && event.sha256 === exportChain.sha256));
  assert.ok(audit.some(event => event.operation === 'album-lock' && event.stage === 'intent' && event.trackId === locked.tracks[0].id));
  await client.close();
  child.kill();
  await exited;
  const restarted = spawn(process.execPath, ['server.mjs'], { env, stdio: 'ignore', windowsHide: true });
  const restartedExit = once(restarted, 'exit');
  const newClient = new Client({ name: 'lama-restart-test', version: '1.0.0' });
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await fetch(origin).then(response => response.ok).catch(() => false)) break;
      assert.ok(attempt < 99);
      await delay(45);
    }
    await newClient.connect(new StdioClientTransport({ command: process.execPath, args: ['backend/mcp-server.mjs'], env }));
    const afterRestart = await newClient.callTool({ name: 'get_approval_status', arguments: version });
    assert.equal(afterRestart.structuredContent.approved, true);
    const persisted = (await readFile(path.join(root, 'audit', 'operations.jsonl'), 'utf8')).trim().split(/\r?\n/).map(JSON.parse);
    assert.deepEqual(persisted.slice(0, audit.length), audit);
    assert.equal(persisted.at(-1).tool, 'get_approval_status');
    const replay = await newClient.callTool({ name: 'adopt_approved_version', arguments: approvedAdopt });
    assert.equal(replay.structuredContent.asset.id, adopted.asset.id);
    const changed = await newClient.callTool({ name: 'adopt_approved_version',
      arguments: { ...approvedAdopt, revision: approved.revision + 1 } });
    assert.equal(changed.structuredContent.code, 'CONFLICT');
    const recovered = await newClient.callTool({ name: 'get_job_result', arguments: { jobId: interrupted.id } });
    assert.equal(recovered.structuredContent.job.state, 'interrupted');
    assert.equal(recovered.structuredContent.job.reconciliationRequired, true);
    const replayJob = await newClient.callTool({ name: 'render_album', arguments: interruptedArgs });
    assert.equal(replayJob.structuredContent.job.id, interrupted.id);
    assert.equal(replayJob.structuredContent.job.state, 'interrupted');
    assert.equal((await fetch(origin + `/api/jobs/${interrupted.id}/album/audio`)).status, 404);
    const retrieved = await newClient.callTool({ name: 'get_job_result', arguments: { jobId: albumJob.id } });
    assert.equal(retrieved.structuredContent.job.state, 'done');
    assert.equal((await fetch(final)).status, 200);
    const staleQc = await fetch(origin + radio.result.reportUrl).then(response => response.json());
    assert.equal(staleQc.radio.approvalState, 'approved_stale');
    const restartedKaraoke = await fetch(karaokeUrl);
    assert.equal(restartedKaraoke.status, 200);
    assert.deepEqual(Buffer.from(await restartedKaraoke.arrayBuffer()), karaokeBytes);
    assert.deepEqual(Buffer.from(await fetch(importedMedia).then(response => response.arrayBuffer())), originalAudio);
    assert.equal((await note().then(response => response.json())).note, 'Independent QA');
    assert.equal((await note({ mono: false }).then(response => response.json())).note, '');
    assert.equal((await note({ revision: pair.revision - 1 })).status, 409);
  } finally {
    await newClient.close().catch(() => {});
    restarted.kill();
    await restartedExit;
  }


});

test('workspace path validation rejects traversal and Windows directory junctions', async t => {
  const base = await mkdtemp(path.join(tmpdir(), 'lama-boundary-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'inside');
  const outside = path.join(base, 'outside');
  await Promise.all([mkdir(root), mkdir(outside)]);
  await writeFile(path.join(outside, 'file'), 'outside');
  const linked = path.join(root, 'link');
  await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(guardWorkspacePath(root, path.join(linked, 'file')), { status: 403 });
  await assert.rejects(guardWorkspacePath(root, outside), { status: 403 });
});
