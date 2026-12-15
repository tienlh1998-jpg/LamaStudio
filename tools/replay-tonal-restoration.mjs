import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SourceStore } from '../backend/source-store.mjs';

const [input, directory, expectedSha] = process.argv.slice(2);
if (!input || !directory || !expectedSha) throw new Error('Usage: node tools/replay-tonal-restoration.mjs INPUT OUTPUT EXPECTED_SHA256');
await mkdir(directory);
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
assert.equal(await hash(input), expectedSha);
const root = path.resolve(directory, 'workspace');
await mkdir(root);
const store = new SourceStore(root);
const source = await store.create({ title: 'TEST-LAMA-001' });
const take = await store.allocateTake(source.id, '.wav');
await mkdir(path.dirname(take.path), { recursive: true });
await copyFile(input, take.path);
assert.equal(await hash(take.path), expectedSha);
let record = await store.addTake(source.id, { id: take.takeId, file: take.relativeFile, name: 'test-lama-001.wav', type: 'audio/wav' });

const listener = createServer();
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
const { port } = listener.address();
listener.close();
await once(listener, 'close');
const origin = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), LUMA_DATA_DIR: root, LUMA_CONFIG_DIR: path.join(root, 'config'),
  LUMA_MCP_PORT: String(port), LUMA_MCP_TOKEN: randomBytes(32).toString('hex'), LUMA_MCP_SOURCE_IDS: source.id };
const child = spawn(process.execPath, ['server.mjs'], { env, stdio: 'inherit', windowsHide: true });
const exited = once(child, 'exit');
const client = new Client({ name: 'test-lama-001', version: '1.0.0' });
const events = [];
const sourceId = source.id;
const steps = [850, 900].map(frequency => ({ type: 'precisionTonalRepair', frequency, q: 200, gain: -3, precision: 'float64', enabled: true, schemaVersion: 1 }));
async function http(url, args) {
  const response = await fetch(origin + url, args && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) });
  const result = await response.json();
  assert.ok(response.ok, JSON.stringify(result));
  if (args || result.state !== 'running') events.push({ url, args, result });
  return result;
}
async function call(name, args) {
  const response = await client.callTool({ name, arguments: args });
  const result = response.structuredContent;
  if (result?.job?.state !== 'running' || name !== 'get_job_result') events.push({ tool: name, args, result, error: response.isError || false });
  assert.equal(response.isError, false, JSON.stringify(result));
  return result;
}
async function wait(id, lookup) {
  for (let i = 0; i < 450; i++) {
    const job = await lookup(id);
    if (job.state !== 'running') {
      assert.equal(job.state, 'done', JSON.stringify(job));
      return job.result;
    }
    await delay(250);
  }
  throw new Error('Job timed out.');
}
async function download(url, filename) {
  const response = await fetch(origin + url);
  assert.ok(response.ok);
  await writeFile(path.join(directory, filename), Buffer.from(await response.arrayBuffer()), { flag: 'wx' });
}
const ref = () => ({ sourceId, revision: record.revision, takeId: take.takeId, steps, requestId: randomUUID() });
try {
  for (let i = 0; i < 100; i++) {
    if (await fetch(origin).then(response => response.ok).catch(() => false)) break;
    if (i === 99) throw new Error('Server failed to start.');
    await delay(50);
  }
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['backend/mcp-server.mjs'], env }));
  await call('get_capabilities', {});
  const lookup = async jobId => (await call('get_job_result', { jobId })).job;
  const analysis = await call('analyze_audio', { sourceId, revision: record.revision, targetType: 'take', targetId: take.takeId, tonal: true, requestId: randomUUID() });
  const detection = await wait(analysis.job.id, lookup);
  const { report } = await call('get_audio_report', { sourceId, reportId: detection.reportId });
  for (const frequency of [850, 900]) assert.ok(report.tonal.components.some(tone => Math.abs(tone.frequency - frequency) < .5));
  record = await store.read(sourceId);
  await call('create_processing_plan', { sourceId, revision: record.revision, takeId: take.takeId, reportId: detection.reportId, intent: 'Assess stable tonal evidence and audition a conservative cut.' });
  await call('validate_effect_chain', { steps });
  await call('analyze_filter_safety', { steps, sampleRate: 48000 });
  const preview = await call('render_preview', { ...ref(), region: { start: 74, end: 88 } });
  const clips = await wait(preview.job.id, lookup);
  await download(clips.originalUrl, 'A-raw.wav');
  await download(clips.previewUrl, 'B-raw.wav');
  const httpJob = await http(`/api/sources/${sourceId}/versions`, ref());
  const backend = await wait(httpJob.id, id => http(`/api/jobs/${id}`));
  await download(backend.version.url, 'backend.wav');
  record = await store.read(sourceId);
  const mcpJob = await call('render_version', ref());
  const mcp = await wait(mcpJob.job.id, lookup);
  await download(mcp.version.url, 'mcp.wav');
  await call('compare_versions', { sourceId, versionId: mcp.version.id, otherVersionId: backend.version.id });
  record = await store.read(sourceId);
  const delta = await call('generate_difference_signal', { sourceId, versionId: mcp.version.id, revision: record.revision, requestId: randomUUID() });
  const difference = await wait(delta.job.id, lookup);
  assert.equal(difference.report.alignment.lagSamples, 0);
  await download(difference.audioUrl, 'delta-f32.wav');
  const approval = await call('request_version_approval', { sourceId, versionId: mcp.version.id });
  assert.equal(approval.approved, false);
  assert.equal((await store.read(sourceId)).approvedVersionId ?? null, null);
  assert.equal(await hash(input), expectedSha);
  assert.equal(await hash(take.path), expectedSha);
  console.log(JSON.stringify({ sourceId, takeId: take.takeId, jobs: { analysis: analysis.job.id, preview: preview.job.id, backend: httpJob.id, mcp: mcpJob.job.id, delta: delta.job.id },
    versions: { backend: backend.version.id, mcp: mcp.version.id }, metrics: mcp.version.metrics, approval }, null, 2));
} finally {
  await writeFile(path.join(directory, 'execution.json'), JSON.stringify(events, null, 2));
  await client.close().catch(() => {});
  child.kill();
  await exited;
}
