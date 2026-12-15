export function validatePrecisionRate(step, sampleRate) {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000 || step.frequency >= sampleRate / 2) {
    throw Object.assign(new Error('Precision repair frequency must be below Nyquist at a supported sample rate (8–192 kHz).'), { status: 400 });
  }
}

export function precisionSafety(step, sampleRate) {
  validatePrecisionRate(step, sampleRate);
  const w = 2 * Math.PI * step.frequency / sampleRate;
  const alpha = Math.sin(w) / (2 * step.q);
  const a = 10 ** (step.gain / 40);
  const denominator = 1 + alpha / a;
  const a1 = -2 * Math.cos(w) / denominator;
  const a2 = (1 - alpha / a) / denominator;
  const b = [(1 + alpha * a) / denominator, a1, (1 - alpha * a) / denominator];
  const discriminant = a1 * a1 - 4 * a2;
  const poleRadius = discriminant < 0 ? Math.sqrt(a2) : (Math.abs(a1) + Math.sqrt(discriminant)) / 2;
  if (!Number.isFinite(poleRadius) || poleRadius >= 1) throw new Error('Unstable precision filter.');
  const settlingSeconds = Math.log(.001) / Math.log(poleRadius) / sampleRate;
  const response = [-2, -1, -.5, 0, .5, 1, 2].map(multiplier => {
    const frequency = step.frequency + multiplier * step.frequency / step.q;
    const omega = 2 * Math.PI * frequency / sampleRate;
    const evaluate = coefficients => coefficients.reduce(([r, i], coefficient, index) =>
      [r + coefficient * Math.cos(omega * index), i - coefficient * Math.sin(omega * index)], [0, 0]);
    const numerator = evaluate(b);
    const divisor = evaluate([1, a1, a2]);
    return { frequency, gainDb: 20 * Math.log10(Math.hypot(...numerator) / Math.hypot(...divisor)),
      phaseDegrees: (Math.atan2(numerator[1], numerator[0]) - Math.atan2(divisor[1], divisor[0])) * 180 / Math.PI };
  });
  let previous = b[0];
  let older = 0;
  let peak = 0;
  for (let i = 1; i <= Math.min(1000000, Math.max(3, Math.ceil(settlingSeconds * sampleRate))); i++) {
    const sample = (b[i] ?? 0) - a1 * previous - a2 * older;
    peak = Math.max(peak, Math.abs(sample));
    older = previous;
    previous = sample;
  }
  return { classification: 'HEURISTIC', method: 'RBJ peaking biquad coefficient model (not a recording assessment)',
    sampleRate, poleRadius, response, impulse: { firstSample: b[0], tailPeak: peak, poleEnvelope60DbSeconds: settlingSeconds },
    transientProxy: { unitImpulsePeakDifference: Math.max(Math.abs(1 - b[0]), peak) },
    warnings: [
      ...(step.q >= 100 ? ['High Q can cause audible ringing around matching tones. Listen to transients and to the delta.'] : []),
      ...(step.region ? ['Wet filter runs with full context through the splice. The existing 10 ms fades blend to dry and truncate the wet tail at the region edges.'] : [])
    ] };
}
