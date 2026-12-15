const range = (min, max, defaultValue, unit) => ({ min, max, default: defaultValue, unit });
const frequency = (defaultValue) => range(20, 20000, defaultValue, 'Hz');
const q = range(.1, 20, 1, 'Q');
const gain = range(-18, 18, 0, 'dB');
const strength = range(0, 1, .25, 'ratio');
const eq = (filter, defaultFrequency) => ({
  parameters: { frequency: frequency(defaultFrequency), q, gain },
  compile: step => `${filter}=f=${step.frequency}:t=q:w=${step.q}:g=${step.gain}:r=f64`
});

const effects = {
  gain: { parameters: { gain }, compile: step => `volume=${step.gain}dB` },
  highpass: { parameters: { frequency: frequency(30), q }, compile: step => `highpass=f=${step.frequency}:t=q:w=${step.q}:r=f64` },
  lowpass: { parameters: { frequency: frequency(16000), q }, compile: step => `lowpass=f=${step.frequency}:t=q:w=${step.q}:r=f64` },
  parametricEq: eq('equalizer', 1000),
  precisionTonalRepair: {
    parameters: { frequency: range(80, 8000, 1000, 'Hz'), q: range(21, 200, 100, 'Q'),
      gain: range(-6, 0, -3, 'dB'), precision: { enum: ['float64'], default: 'float64' } },
    compile: step => `equalizer=f=${step.frequency}:t=q:w=${step.q}:g=${step.gain}:r=f64`
  },
  lowShelf: eq('lowshelf', 120),
  highShelf: eq('highshelf', 8000),
  notch: { parameters: { frequency: frequency(1000), q }, compile: step => `bandreject=f=${step.frequency}:t=q:w=${step.q}:r=f64` },
  dehum: {
    parameters: { frequency: { enum: [50, 60], default: 50, unit: 'Hz' }, depth: range(0, 18, 9, 'dB') },
    compile: step => [1, 2, 3].map(n => `equalizer=f=${n * step.frequency}:t=q:w=12:g=${-step.depth / n}:r=f64`).join(',')
  },
  declick: { parameters: {}, compile: () => 'adeclick' },
  deesser: {
    parameters: { intensity: range(0, 1, .2, 'ratio'), amount: range(0, 1, .3, 'ratio') },
    compile: step => `deesser=i=${step.intensity}:m=${step.amount}`
  },
  compressor: {
    parameters: { threshold: range(-36, 0, -18, 'dBFS'), ratio: range(1, 12, 2, 'ratio'), attack: range(1, 200, 20, 'ms'), release: range(10, 1000, 150, 'ms') },
    compile: step => `acompressor=threshold=${10 ** (step.threshold / 20)}:ratio=${step.ratio}:attack=${step.attack}:release=${step.release}`
  },
  limiter: {
    parameters: { ceiling: range(-12, 0, -1, 'dBFS') },
    compile: step => `alimiter=limit=${10 ** (step.ceiling / 20)}:level=0:latency=1`
  },
  stereoBalance: {
    stereoOnly: true, parameters: { balance: range(-1, 1, 0, 'ratio') },
    compile: step => `stereotools=balance_in=${step.balance}`
  },
  stereoWidth: {
    stereoOnly: true, parameters: { width: range(.015625, 2, 1, 'ratio') },
    compile: step => `stereotools=slev=${step.width}`
  },
  denoise: { parameters: { strength } },
  deharsh: { parameters: { strength, mode: { enum: ['soften', 'whistle'], default: 'soften' }, frequency: range(1000, 14000, 6500, 'Hz') } },
  matchEq: { parameters: { strength, profileId: { type: 'uuid', required: true } } },
  loudnorm: { parameters: { targetLufs: { enum: [-23, -16, -14], default: -16, unit: 'LUFS' }, truePeak: { enum: [-2, -1.5, -1], default: -1.5, unit: 'dBTP' } } }
};

export function effectSchemas() {
  return Object.entries(effects).map(([type, { parameters, stereoOnly = false }]) => ({
    type, parameters, stereoOnly, schemaVersion: 1, engine: 'ffmpeg', regionSupported: true
  }));
}

export function compileEffect(step) {
  return effects[step.type].compile?.(step) ?? null;
}

export function isStereoEffect(step) {
  return effects[step.type].stereoOnly === true;
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const invalid = message => Object.assign(new Error(message), { status: 400 });

export function normalizeSteps(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > 10) throw invalid('Effect chain requires 1 to 10 steps.');
  return steps.map(step => {
    if (!step || !Object.hasOwn(effects, step.type)) throw invalid('Unknown effect.');
    if (step.schemaVersion !== undefined && step.schemaVersion !== 1) throw invalid('Unsupported effect schema version.');
    if (step.enabled !== undefined && typeof step.enabled !== 'boolean') throw invalid('Invalid effect bypass state.');
    const { parameters } = effects[step.type];
    const normalized = { type: step.type, schemaVersion: 1, enabled: step.enabled ?? true };
    if (step.region !== undefined) {
      const { start, end } = step.region ?? {};
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < .04) {
        throw invalid('Vùng áp dụng phải dài ít nhất 0,04 giây.');
      }
      normalized.region = { start, end };
    }
    for (const [name, schema] of Object.entries(parameters)) {
      if (step.type === 'deharsh' && name === 'frequency' && normalized.mode !== 'whistle') continue;
      const value = Object.hasOwn(step, name) ? step[name] : schema.default;
      const legacyNumber = ['denoise', 'matchEq', 'loudnorm'].includes(step.type) && typeof value === 'string';
      const parsed = legacyNumber && name !== 'profileId' ? Number(value) : value;
      const valid = schema.enum ? schema.enum.includes(parsed)
        : schema.type === 'uuid' ? typeof parsed === 'string' && UUID.test(parsed)
        : Number.isFinite(parsed) && parsed >= schema.min && parsed <= schema.max;
      if (!valid || (step.type === 'deharsh' && name === 'frequency' && !Number.isInteger(parsed))) {
        throw invalid(name === 'frequency' ? 'Tần số không hợp lệ.' : `Invalid parameter: ${step.type}.${name}`);
      }
      normalized[name] = parsed;
    }
    return normalized;
  });
}
