/** Immutable model provenance. Executable runtime is bundled, only these data files are fetched. */
export const MODEL_REVISION = '7cabf76b9b6ef9e063a08ef95aaaeadff4e03c1a';
export const MODEL_BASE_URL = `https://huggingface.co/Steven10429/laya-typed-decisions-webgpu-q4/resolve/${MODEL_REVISION}`;
export const MODEL_FILES = {
  'rl_agent_config.json': { bytes: 847, sha256: 'ebf0cd524d92342a6be5e48e9fca3d7c2babfb5a56ccd79d2171ef5d8c7f7be8' },
  'tokenizer.json': { bytes: 3583228, sha256: '6c8aaa9a542084f2457eab775d4eeb51f92a70c0fd9de28d5edb0ddec3c08d30' },
  'encoder.onnx': { bytes: 2946172, sha256: 'bf145fe2efd337f60a9f2301fb058e0af3be73a79e1fc5805c60fcb5b3fe0646' },
  'encoder.onnx.data': { bytes: 421007360, sha256: '42e9a806de399813867388238ca45f171bf3e56b5478e05ee342752839188264' },
  'head.onnx': { bytes: 210927, sha256: '15c7de3da7b8e36882da2d1fab03ccaae9239d06000fd12b6e4c8ea50f3abc88' },
  'head.onnx.data': { bytes: 38804480, sha256: 'e7b6c6c95652ff8b1d2270de4ea1684a73af5439379e82fb164fe3101af9b9c7' },
} as const;
export const MODEL_TOTAL_BYTES = Object.values(MODEL_FILES).reduce((total, file) => total + file.bytes, 0);
export const MODEL_CACHE = 'x-lockin-laya-verified-v2';
