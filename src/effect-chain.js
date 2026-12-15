const labels = {
  precisionTonalRepair: 'Phục hồi âm hẹp (nâng cao)', gain: 'Âm lượng', highpass: 'Cắt tần thấp', lowpass: 'Cắt tần cao',
  parametricEq: 'EQ tham số', lowShelf: 'EQ dải thấp', highShelf: 'EQ dải cao',
  notch: 'Lọc dải hẹp', dehum: 'Giảm ù điện', declick: 'Giảm tiếng lách tách',
  denoise: 'Giảm tạp âm', deharsh: 'Giảm gắt', deesser: 'Giảm âm xuýt',
  compressor: 'Nén động', limiter: 'Giới hạn đỉnh mẫu', stereoBalance: 'Cân bằng trái/phải',
  stereoWidth: 'Độ rộng stereo', loudnorm: 'Chuẩn hóa loudness', matchEq: 'EQ tham chiếu'
};
export const effectLabel = type => labels[type] ?? type;

const parameterLabels = {
  precision: 'Độ chính xác', frequency: 'Tần số', gain: 'Mức chỉnh', depth: 'Độ giảm', strength: 'Cường độ',
  mode: 'Chế độ', intensity: 'Cường độ', amount: 'Mức áp dụng', threshold: 'Ngưỡng',
  ratio: 'Tỉ lệ', attack: 'Thời gian tác động', release: 'Thời gian nhả', ceiling: 'Trần đỉnh',
  balance: 'Cân bằng', width: 'Độ rộng', targetLufs: 'Loudness mục tiêu', truePeak: 'Trần true peak',
  profileId: 'Hồ sơ tham chiếu', q: 'Hệ số Q'
};

export const effectPresetKey = 'lama-effect-preset-v1';

export function showEffectChain({ ctx, take, versions, effects, profiles, submit, analyze, advisor, escape }) {
  const dialog = ctx.modal(`<header><h2>Chuỗi hiệu ứng</h2><button class="icon-button" data-close aria-label="Đóng">×</button></header>
    <div class="source-process-form">
      <label class="control-label">Nạp chuỗi từ version<select data-chain-version><option value="">Chuỗi trống</option>${versions.map(v => `<option value="${escape(v.id)}">${escape(v.label)}</option>`).join('')}</select></label>
      <div class="source-form-row"><label class="control-label">Hiệu ứng<select data-chain-type>${effects.filter(effect => effect.type !== 'matchEq' || profiles.length).map(effect => `<option value="${effect.type}">${labels[effect.type]}</option>`).join('')}</select></label><button class="button quiet" data-chain-add>Thêm</button></div>
      <div data-chain-rows></div>
      ${advisor ? '<div class="source-form-row"><label class="control-label">Mục tiêu xử lý<input data-chain-intent maxlength="500" value="Giảm ù trong bản phối"></label><button class="button quiet" data-chain-advice>Tư vấn từ số đo</button></div><div data-chain-advice-result></div>' : ''}
      <div class="source-form-row"><button class="button quiet" data-chain-undo>Hoàn tác</button><button class="button quiet" data-chain-save>Lưu preset</button><button class="button quiet" data-chain-load>Nạp preset</button></div>
      <div class="source-form-row"><label class="control-label">Từ (giây)<input data-chain-start type="number" min="0" step="0.01" value="0"></label><label class="control-label">Đến (giây)<input data-chain-end type="number" min="0.2" step="0.01" value="${Math.min(15, take.duration || 15)}"></label></div>
      <div class="source-form-row"><button class="button quiet" data-chain-analyze>Phân tích vùng</button><button class="button quiet" data-chain-preview>Nghe thử vùng</button><button class="button primary" data-chain-render>Tạo version toàn bài</button></div>
      <details><summary>An toàn bộ lọc nâng cao</summary>
        <label class="control-label">Tần số lấy mẫu nguồn (Hz)<input data-chain-rate type="number" min="8000" max="192000" value="48000"></label>
        <button class="button quiet" data-chain-safety>Đo mô hình bộ lọc</button><p data-chain-safety-result role="status"></p></details>
      <p data-chain-status role="status"></p><div data-chain-result></div>
    </div>`);
  const select = name => dialog.querySelector(`[data-chain-${name}]`);
  const rows = select('rows');
  const result = select('result');
  const status = select('status');
  const history = [];
  const registry = new Map(effects.map(effect => [effect.type, effect]));
  let chain = [];

  const options = (values, value) => values.map(([key, label]) =>
    `<option value="${escape(String(key))}" ${key === value ? 'selected' : ''}>${escape(String(label))}</option>`).join('');
  function render() {
    rows.innerHTML = chain.map((step, index) => {
      const schema = registry.get(step.type);
      const controls = Object.entries(schema.parameters).map(([name, parameter]) => {
        const value = step[name] ?? parameter.default;
        let field;
        if (name === 'profileId') {
          field = `<select data-param="${name}">${options(profiles.map(item => [item.id, item.name]), value)}</select>`;
        } else if (parameter.enum) {
          const names = { soften: 'Làm dịu', whistle: 'Giảm tiếng rít' };
          field = `<select data-param="${name}">${options(parameter.enum.map(key => [key, names[key] ?? key]), value)}</select>`;
        } else {
          field = `<input data-param="${name}" type="number" min="${parameter.min}" max="${parameter.max}" step="any" value="${Number(value)}">`;
        }
        return `<label class="control-label">${parameterLabels[name]}${parameter.unit ? ` (${parameter.unit})` : ''}${field}</label>`;
      }).join('');
      return `<fieldset class="source-note" data-chain-index="${index}"><legend>${labels[step.type]}</legend><div class="source-form-row">
        <label><input type="checkbox" data-param="enabled" ${step.enabled !== false ? 'checked' : ''}> Bật</label>
        <button class="button quiet small" data-move="-1" ${index === 0 ? 'disabled' : ''} aria-label="Đưa lên">↑</button>
        <button class="button quiet small" data-move="1" ${index === chain.length - 1 ? 'disabled' : ''} aria-label="Đưa xuống">↓</button>
        <button class="button quiet small" data-region-toggle>${step.region ? `Bỏ vùng (${step.region.start}–${step.region.end} s)` : 'Giới hạn theo vùng đã chọn'}</button>
        <button class="button quiet small" data-remove>Xóa</button></div><div class="source-form-row">${controls}</div></fieldset>`;
    }).join('') || '<p>Thêm hiệu ứng hoặc nạp chuỗi từ một version.</p>';
    select('undo').disabled = !history.length;
    select('add').disabled = chain.length >= 10;
    select('preview').disabled = !chain.length;
    select('render').disabled = !chain.length;
  }

  function snapshot() {
    history.push(structuredClone(chain));
    if (history.length > 30) history.shift();
  }
  function update(operation) {
    snapshot();
    operation();
    render();
  }

  rows.onchange = event => {
    const field = event.target.closest('[data-param]');
    if (!field) return;
    const step = chain[Number(field.closest('fieldset').dataset.chainIndex)];
    const name = field.dataset.param;
    const schema = registry.get(step.type).parameters[name];
    snapshot();
    step[name] = name === 'enabled' ? field.checked : field.type === 'number' ? field.valueAsNumber
      : schema.enum?.every(value => typeof value === 'number') ? Number(field.value) : field.value;
    select('undo').disabled = false;
  };
  rows.onclick = event => {
    const button = event.target.closest('[data-move], [data-remove], [data-region-toggle]');
    if (!button) return;
    const index = Number(button.closest('fieldset').dataset.chainIndex);
    if (button.hasAttribute('data-region-toggle')) {
      const step = chain[index];
      if (step.region) update(() => { delete step.region; });
      else {
        const start = select('start').valueAsNumber;
        const end = select('end').valueAsNumber;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < .04) {
          status.textContent = 'Chọn vùng ít nhất 0,04 giây.';
          return;
        }
        update(() => { step.region = { start, end }; });
      }
      return;
    }
    update(() => {
      const [step] = chain.splice(index, 1);
      if (button.hasAttribute('data-move')) chain.splice(index + Number(button.dataset.move), 0, step);
    });
  };
  select('add').onclick = () => update(() => {
    const { type, parameters } = registry.get(select('type').value);
    const step = { type, enabled: true };
    for (const [name, schema] of Object.entries(parameters)) {
      step[name] = name === 'profileId' ? profiles[0]?.id : schema.default;
    }
    chain.push(step);
  });
  select('version').onchange = () => update(() => {
    chain = structuredClone(versions.find(version => version.id === select('version').value)?.steps ?? []);
  });
  select('undo').onclick = () => { chain = history.pop(); render(); };
  select('save').onclick = () => {
    try { localStorage.setItem(effectPresetKey, JSON.stringify(chain)); status.textContent = 'Đã lưu preset trên trình duyệt.'; }
    catch (error) { status.textContent = error.message; }
  };
  select('load').onclick = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(effectPresetKey) || 'null');
      if (!Array.isArray(saved) || saved.length > 10 || saved.some(step => !registry.has(step?.type))) {
        status.textContent = 'Chưa có preset tương thích.';
        return;
      }
      update(() => { chain = saved; });
    } catch (error) { status.textContent = error.message; }
  };

  if (advisor) select('advice').onclick = async () => {
    const button = select('advice');
    const panel = select('advice-result');
    button.disabled = true;
    panel.textContent = 'Đang đọc số đo…';
    try {
      const { plan } = await advisor(select('intent').value);
      const decisions = {
        NO_PROCESSING_REQUIRED: 'Giữ nguyên nguồn', INSUFFICIENT_EVIDENCE: 'Chưa đủ dữ liệu',
        LISTENING_REVIEW_REQUIRED: 'Cần nghe kiểm tra', TRIAL_RECOMMENDED: 'Có thể nghe bản thử',
        PROCESSING_RECOMMENDED: 'Có căn cứ cân nhắc xử lý', MANUAL_INTERVENTION_REQUIRED: 'Cần kiểm tra nguồn',
        UNSUPPORTED_CONDITION: 'Bố trí audio chưa được hỗ trợ'
      };
      panel.textContent = `${decisions[plan.decision] ?? plan.decision}. ${plan.reason} ${plan.recommendedNextAction}`;
      const trial = plan.optionalTrialChain ?? [];
      if (!trial.length) return;
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'button quiet small';
      add.textContent = 'Thêm bước thử (tùy chọn)';
      add.onclick = () => {
        if (chain.length + trial.length > 10) { status.textContent = 'Chuỗi tối đa 10 hiệu ứng.'; return; }
        update(() => { chain.push(...trial); });
        add.disabled = true;
      };
      panel.append(' ', add);
    } catch (error) { panel.textContent = error.message; }
    finally { button.disabled = false; }
  };

  select('safety').onclick = async () => {
    const status = select('safety-result');
    try {
      const response = await fetch('/api/effects/precision-safety', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ steps: chain, sampleRate: select('rate').valueAsNumber }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      status.textContent = data.effects.length ? data.effects.map(({ step, safety }) =>
        `${step.frequency} Hz · đuôi mô hình −60 dB sau ${(safety.impulse.poleEnvelope60DbSeconds * 1000).toFixed(0)} ms. ${step.q >= 100 ? 'Q cao, nghe kiểm tra ringing.' : ''}`
      ).join(' ') : 'Chuỗi chưa có bước phục hồi âm hẹp đang bật.';
    } catch (error) { status.textContent = error.message; }
  };

  async function run(kind) {
    if (kind !== 'analyze' && [...rows.querySelectorAll('input[type=number]')].some(field => !field.value || !field.reportValidity())) return;
    const region = { start: select('start').valueAsNumber, end: select('end').valueAsNumber };
    const buttons = [...dialog.querySelectorAll('button, input, select')];
    const states = buttons.map(control => control.disabled);
    buttons.forEach(control => { control.disabled = true; });
    status.textContent = 'Đang xử lý…';
    try {
      const output = kind === 'analyze' ? await analyze(region)
        : await submit(structuredClone(chain), kind === 'preview' ? region : undefined);
      status.textContent = output ? '' : 'Tác vụ chưa tạo kết quả.';
      if (kind === 'preview' && output) showComparison(result, output);
      if (kind === 'analyze' && output) {
        const value = output.metrics.lufs;
        const range = output.coverage.region;
        result.innerHTML = `<p>${range.start.toFixed(2)}–${range.end.toFixed(2)} s · ${Number.isFinite(value) ? value.toFixed(1) : '—'} LUFS</p>${output.spectrogram ? `<img src="${escape(output.spectrogram)}" alt="Phổ tần vùng đã chọn" style="max-width:100%">` : ''}`;
      }
    } catch (error) {
      status.textContent = error.message;
    } finally {
      buttons.forEach((control, index) => { control.disabled = states[index]; });
    }
  }
  for (const kind of ['analyze', 'preview', 'render']) select(kind).onclick = () => run(kind);
  render();
}

function showComparison(root, output) {
  root.replaceChildren();
  const player = document.createElement('audio');
  player.controls = true;
  player.preload = 'metadata';
  player.src = output.originalUrl;
  const values = [output.before.lufs, output.after.lufs];
  const measured = values.every(Number.isFinite);
  const target = measured ? Math.min(...values) : 0;
  const volume = index => measured ? 10 ** ((target - values[index]) / 20) : 1;
  const metrics = document.createElement('p');
  const display = value => Number.isFinite(value) ? value.toFixed(1) : '—';
  metrics.textContent = `Gốc ${display(values[0])} LUFS, ${display(output.before.truePeakDb)} dBTP · Xử lý ${display(values[1])} LUFS, ${display(output.after.truePeakDb)} dBTP${measured ? ' · Đã cân mức nghe' : ''}`;
  player.volume = volume(0);
  let selection = 0;
  let position = 0;
  let playing = false;
  player.onloadedmetadata = () => {
    player.currentTime = Math.min(position, player.duration);
    if (playing) player.play().catch(() => {});
  };
  const buttons = [output.originalUrl, output.previewUrl].map((url, index) => {
    const button = document.createElement('button');
    button.className = 'button quiet small';
    button.textContent = index ? 'B · Đã xử lý' : 'A · Gốc';
    button.onclick = () => {
      if (index === selection) return;
      selection = index;
      position = player.currentTime;
      playing = !player.paused;
      player.src = url;
      player.volume = volume(index);
    };
    return button;
  });
  root.append(metrics, ...buttons, player);
}
