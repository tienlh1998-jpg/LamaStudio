import { normalizeSteps } from './effect-registry.mjs';

export function buildPlan(args, report) {
  const metrics = report.metrics ?? {};
  const findings = [];
  const trials = [];
  const limitations = [
    'A full mix does not identify the origin of individual components.',
    'Sampled findings cannot exclude issues outside their coverage.'
  ];
  let decision = 'NO_PROCESSING_REQUIRED';
  let reason = 'No issue crossed the review thresholds in the measured and sampled evidence.';
  let nextAction = 'Keep the original. Listen before making artistic changes.';
  const add = (metric, value, observation, risk, coverage) => {
    const provenance = report.provenance?.[metric] ?? coverage ?? { classification: 'HEURISTIC' };
    findings.push({ metric, evidence: value, evidenceProvenance: provenance, observation, risk });
  };
  const fullFile = report.coverage?.scope === 'full-file';
  const measured = ['rmsDb', 'peakDb', 'truePeakDb', 'lufs', 'lra'].every(key => Number.isFinite(metrics[key]));
  if (Number.isFinite(report.channels) && report.channels > 2) {
    decision = 'UNSUPPORTED_CONDITION';
    reason = 'The advisory stereo model does not represent this multichannel layout.';
    nextAction = 'Review using a monitor and workflow for the actual channel layout.';
  } else if (!fullFile || !measured || metrics.rmsDb < -65) {
    decision = 'INSUFFICIENT_EVIDENCE';
    reason = 'Full-file measurements are incomplete or the signal is too quiet to assess.';
    nextAction = 'Check the input and measure an audible full take.';
  }
  if (Number.isFinite(metrics.clippingPercent) && metrics.clippingPercent >= .1) {
    add('clippingPercent', metrics.clippingPercent, 'Potential clipping in the decoded samples.', 'Limiting cannot recover waveform already lost.');
  }
  if (Number.isFinite(metrics.dcOffset) && Math.abs(metrics.dcOffset) >= .002) {
    add('dcOffset', metrics.dcOffset, 'Measured mean sample offset exceeds the review threshold.', 'Filtering can change low-end phase and content.');
    trials.push({ type: 'highpass', frequency: 20 });
  }
  if (Number.isFinite(metrics.stereoBalanceDb) && Math.abs(metrics.stereoBalanceDb) >= 3) {
    add('stereoBalanceDb', metrics.stereoBalanceDb, 'Sampled channels differ substantially in level.', 'Balance may be intentional.');
  }
  if (Number.isFinite(metrics.hfRatio) && metrics.hfRatio >= .10) {
    add('hfRatio', metrics.hfRatio, 'Elevated high-frequency share in sampled audio.', 'Mix brightness does not establish vocal harshness.');
  }
  const upperBand = report.spectralBalance;
  const upperIndex = upperBand?.edgesHz?.findIndex(edge => edge === 5000);
  const upperRatio = upperIndex >= 0 && upperBand.edgesHz[upperIndex + 1] === 10000
    ? upperBand.fractions?.[upperIndex] : null;
  if (Number.isFinite(upperRatio) && upperRatio >= .45) {
    add('upperBandShare', upperRatio, 'Strong 5–10 kHz energy in the decoded mix.',
      'Intentional brightness, instruments and vocal energy can overlap. Listen before deciding whether to process.',
      { classification: 'MEASURED', method: upperBand.method, windows: upperBand.windows, interval: report.coverage?.fullFile });
  }
  if (upperBand?.upperBandRegions?.length) {
    add('upperBandBurst', { regions: upperBand.upperBandRegions }, 'Short active regions are dominated by 5–10 kHz energy.',
      'An instrument, intentional edit or vocal may contribute. Listen at the reported times before acting.',
      { classification: 'HEURISTIC', method: 'At least three active FFT windows; 55% band share; at most 1.5 seconds.' });
  }
  if (Number.isFinite(metrics.truePeakDb) && metrics.truePeakDb >= -.5) {
    add('truePeakDb', metrics.truePeakDb, 'Limited true-peak headroom.', 'Gain or limiting can alter the intended presentation.');
  }
  if (Number.isFinite(metrics.lufs) && (metrics.lufs < -24 || metrics.lufs > -10)) {
    add('lufs', metrics.lufs, 'Loudness is outside the broad listening-review band.', 'A delivery target depends on the project.');
  }
  if (Number.isFinite(metrics.lra) && metrics.lra >= 12) {
    add('lra', metrics.lra, 'Wide loudness range.', 'Dynamic contrast can be intentional.');
  }
  for (const tone of (report.tonal?.components ?? []).slice(0, 4)) {
    add('tonal', tone, 'Persistent tonal component of unknown origin.', 'A narrow cut can attenuate a musical harmonic or cause ringing.',
      { classification: 'HEURISTIC', method: report.tonal.method, coveredSeconds: report.tonal.coveredSeconds });
    if (tone.frequency >= 80 && tone.frequency <= 8000) {
      trials.push({ type: 'precisionTonalRepair', frequency: tone.frequency, q: 100, gain: -2 });
    }
  }
  if (decision === 'NO_PROCESSING_REQUIRED' && findings.length) {
    const clipping = findings.some(finding => finding.metric === 'clippingPercent');
    const dc = findings.some(finding => finding.metric === 'dcOffset');
    const tonalOnly = findings.every(finding => finding.metric === 'tonal');
    decision = clipping ? 'MANUAL_INTERVENTION_REQUIRED' : dc ? 'PROCESSING_RECOMMENDED'
      : tonalOnly && trials.length ? 'TRIAL_RECOMMENDED' : 'LISTENING_REVIEW_REQUIRED';
    reason = clipping ? 'Possible source clipping needs direct inspection and comparison with the upstream recording.'
      : dc ? 'A measured DC offset justifies evaluating corrective processing.'
      : tonalOnly ? 'Tonal persistence establishes a listening checkpoint; origin and audibility remain uncertain.'
      : 'Review the findings in context before deciding whether to process.';
    nextAction = clipping ? 'Inspect the original waveform and request a clean upstream take if clipping is confirmed.'
      : trials.length ? 'Listen to the original, then explicitly choose an optional level-matched trial.'
      : 'Listen to the flagged material and confirm the delivery target.';
  }
  const optionalTrialChain = ['TRIAL_RECOMMENDED', 'PROCESSING_RECOMMENDED', 'LISTENING_REVIEW_REQUIRED'].includes(decision)
    && trials.length ? normalizeSteps(trials) : [];
  const detectedRegions = findings.flatMap(item => item.evidence?.regions?.slice(0, 2) ?? []);
  const interval = report.coverage?.fullFile;
  const listeningCheckpoints = detectedRegions.map(region => ({
    ...region, guidance: 'Compare the original, matched trial and difference at this detected region.'
  }));
  if (findings.length && Number.isFinite(interval?.start) && Number.isFinite(interval?.end) && interval.end > interval.start) {
    const span = interval.end - interval.start;
    const start = interval.start + Math.max(0, (span - 8) / 2);
    listeningCheckpoints.push({ start, end: Math.min(start + 8, interval.end), kind: 'representative',
      guidance: 'Choose active music here or elsewhere in the take. Compare matched playback and listen for changes to the mix.' });
  }
  return {
    schemaVersion: 2, sourceId: args.sourceId, takeId: args.takeId, sourceRevision: args.revision,
    reportId: args.reportId, intent: args.intent, decision, reason, evidence: findings,
    confidence: decision === 'INSUFFICIENT_EVIDENCE' ? 'low' : 'conditional',
    analysisLimitations: limitations, expectedBenefit: optionalTrialChain.length ? 'Evaluate a specific finding with a reversible comparison.' : null,
    risks: findings.map(item => item.risk), defaultEffectChain: [], optionalTrialChain,
    listeningCheckpoints,
    requiredApproval: { trial: 'explicit user selection', adoption: 'manual source approval' },
    recommendedNextAction: nextAction,
    findings, steps: [], approvalRequired: true, defaultChoice: 'keep-original'
  };
}
