import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { SourceStore } from '../backend/source-store.mjs';
import { runFFmpeg } from '../backend/render.mjs';

test('TEST-LAMA-003: decoded fixtures traverse backend analysis and advisor routes', { timeout: 120000 }, async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'lama-advisor-qa-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  socket.close();
  await once(socket, 'close');
  const child = spawn(process.execPath, ['server.mjs'], { windowsHide: true, stdio: 'ignore',
    env: { ...process.env, PORT: String(port), LUMA_DATA_DIR: workspace, LUMA_CONFIG_DIR: path.join(workspace, 'config') } });
  const closed = once(child, 'exit');
  try {
    const origin = `http://127.0.0.1:${port}`;
    const store = new SourceStore(workspace);
    const request = async (url, json) => {
      const response = await fetch(origin + url, json && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) });
      const result = await response.json();
      assert.ok(response.ok, JSON.stringify(result));
      return result;
    };
    for (let i = 0; i < 100; i++) {
      if (await fetch(origin).then(r => r.ok).catch(() => false)) break;
      assert.ok(i < 99);
      await delay(40);
    }
    const fixtures = [
      ['clean-pcm', 'aevalsrc=0.13*sin(2*PI*(310*t+8*t*t)):s=16000:d=8', false, 'NO_PROCESSING_REQUIRED'],
      ['silence', 'anullsrc=r=16000:cl=mono:d=8', false, 'INSUFFICIENT_EVIDENCE'],
      ['stable-tone', 'aevalsrc=0.12*sin(2*PI*611*t):s=16000:d=8', true, 'TRIAL_RECOMMENDED'],
      ['harmonic-content', 'aevalsrc=0.08*sin(2*PI*220*t)+0.04*sin(2*PI*440*t):s=16000:d=8', true, 'LISTENING_REVIEW_REQUIRED'],
      ['quiet-only', 'aevalsrc=0.00001*sin(2*PI*440*t):s=16000:d=8', true, 'INSUFFICIENT_EVIDENCE'],
      ['dc-offset', 'aevalsrc=0.03+0.13*sin(2*PI*440*t):s=16000:d=8', false, 'PROCESSING_RECOMMENDED'],
      ['hard-clip', 'aevalsrc=1.5*sin(2*PI*330*t):s=16000:d=8', false, 'MANUAL_INTERVENTION_REQUIRED'],
      ['stereo-imbalance', 'aevalsrc=0.16*sin(2*PI*440*t)|0.04*sin(2*PI*440*t):s=16000:d=8', false, 'LISTENING_REVIEW_REQUIRED'],
      ['quiet-program', 'aevalsrc=0.01*sin(2*PI*440*t):s=16000:d=8', false, 'LISTENING_REVIEW_REQUIRED'],
      ['headroom', 'aevalsrc=0.98*sin(2*PI*440*t):s=16000:d=8', false, 'LISTENING_REVIEW_REQUIRED'],
      ['bright-mix', 'aevalsrc=0.12*sin(2*PI*7100*t)+0.06*sin(2*PI*400*t):s=48000:d=8', false, 'LISTENING_REVIEW_REQUIRED'],
      ['upper-burst', 'aevalsrc=0.12*sin(2*PI*400*t)+0.24*sin(2*PI*7100*t)*between(t\\,4\\,4.35):s=48000:d=8', false, 'LISTENING_REVIEW_REQUIRED'],
      ['dc-and-balance', 'aevalsrc=0.025+0.17*sin(2*PI*530*t)|0.025+0.04*sin(2*PI*477*t):s=48000:d=10', false, 'PROCESSING_RECOMMENDED']
    ];
    for (const [name, fixture, tonal, expected] of fixtures) {
      const source = await store.create({ title: name });
      const take = await store.allocateTake(source.id, '.wav');
      await mkdir(path.dirname(take.path), { recursive: true });
      await runFFmpeg(['-f', 'lavfi', '-i', fixture, take.path]);
      const sourceBytes = await readFile(take.path);
      const record = await store.addTake(source.id, { id: take.takeId, file: take.relativeFile, name, type: 'audio/wav' });
      const endpoint = `/api/sources/${source.id}`;
      let job = await request(endpoint + '/analyze', { targetType: 'take', targetId: take.takeId, revision: record.revision, tonal });
      for (let i = 0; i < 250 && job.state === 'running'; i++) { await delay(40); job = await request('/api/jobs/' + job.id); }
      assert.equal(job.state, 'done', JSON.stringify(job));
      const savedReport = await store.readReport(source.id, job.result.reportId);
      if (name === 'clean-pcm') {
        assert.ok(savedReport.report.shortTerm.frames > 0);
        assert.equal(savedReport.report.nativePcm.frames, 128000);
        assert.equal(savedReport.report.metrics.stereoCorrelation, null);
        assert.ok(savedReport.report.spectralBalance.fractions.length);
      }
      if (name === 'hard-clip') {
        assert.ok(savedReport.report.metrics.clipSamplesPerChannel[0] > 0);
        assert.equal(savedReport.report.provenance.clippingPercent.classification, 'MEASURED');
      }
      const revision = (await store.read(source.id)).revision;
      const { plan } = await request(endpoint + '/advisor', { takeId: take.takeId, revision, reportId: job.result.reportId, intent: 'Review without altering audio' });
      assert.equal(plan.decision, expected, JSON.stringify({name, findings:plan.findings}));
      assert.deepEqual(plan.defaultEffectChain, []);
      assert.deepEqual(plan.steps, []);
      if (expected === 'TRIAL_RECOMMENDED') assert.ok(plan.optionalTrialChain.length);
      if (name === 'bright-mix') {
        assert.ok(plan.evidence.some(item => item.metric === 'upperBandShare'));
        assert.deepEqual(plan.optionalTrialChain, []);
      }
      if (name === 'upper-burst') {
        const evidence = plan.evidence.find(item => item.metric === 'upperBandBurst');
        assert.equal(evidence.evidenceProvenance.classification, 'HEURISTIC');
        assert.ok(evidence.evidence.regions.some(region => Math.abs(region.start - 4) < .1 && Math.abs(region.end - 4.35) < .1));
        assert.deepEqual(plan.optionalTrialChain, []);
      }
      if (name === 'dc-and-balance') {
        assert.ok(plan.evidence.some(item => item.metric === 'dcOffset'));
        assert.ok(plan.evidence.some(item => item.metric === 'stereoBalanceDb'));
        assert.ok(plan.listeningCheckpoints.some(item => item.end > item.start && item.guidance));
      }
      assert.deepEqual(await readFile(take.path), sourceBytes);
      assert.equal((await store.read(source.id)).versions.length, 0);
      t.diagnostic(`${name}: ${plan.decision}; job ${job.id}, report ${job.result.reportId}`);
    }
  } finally {
    child.kill();
    await closed;
  }
});
