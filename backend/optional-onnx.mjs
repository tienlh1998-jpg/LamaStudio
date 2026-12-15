import { createRequire } from 'node:module';

const require = createRequire(new URL('../optional-onnx/package.json', import.meta.url));

export function onnxRuntime() {
  if (process.env.LUMA_ENABLE_ONNX !== '1') throw new Error('Optional ONNX runtime is disabled.');
  return require('onnxruntime-node');
}
