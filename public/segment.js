/**
 * 浏览器本地分割。用法：
 *   import { segmentHair } from '/segment.js';
 *   const { width, height, hairMask, faceMask } = await segmentHair(cleanCanvas);
 *   // 两张掩膜均按 y * width + x 取值，0 为背景，255 为前景，可直接用作 alpha。
 * 复用仓库中的 MediaPipe 和 WASM。默认只下载模型，照片不会传给模型托管方。
 * 离线部署可传 { modelAssetPath: '/models/selfie_multiclass_256x256.tflite' }。
 */
const MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite';
const instances = new Map();

async function loadSegmenter(modelAssetPath) {
  const { FilesetResolver, ImageSegmenter } = await import('./vendor/mediapipe/vision_bundle.mjs');
  // 先获取模型，下载失败时不创建 WASM 实例。并发调用共用下方同一 Promise。
  const response = await fetch(modelAssetPath, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`模型下载失败 (HTTP ${response.status})`);
  const modelAssetBuffer = new Uint8Array(await response.arrayBuffer());
  const files = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
  return ImageSegmenter.createFromOptions(files, {
    baseOptions: { modelAssetBuffer, delegate: 'CPU' },
    runningMode: 'IMAGE',
    outputCategoryMask: true,
    outputConfidenceMasks: false,
  });
}

function getSegmenter(path) {
  if (!instances.has(path)) {
    const pending = loadSegmenter(path).catch((cause) => {
      if (instances.get(path) === pending) instances.delete(path);
      throw new Error('分割模型加载失败，请检查网络或本地模型路径后重试', { cause });
    });
    instances.set(path, pending);
  }
  return instances.get(path);
}

/** SelfieMulticlass 类别表见 https://ai.google.dev/edge/mediapipe/solutions/vision/image_segmenter
 * 只选 1 (hair) 和 3 (face-skin)，排除身体皮肤、衣服和配饰。 */
export function splitCategoryMask(labels, width, height) {
  if (!(labels instanceof Uint8Array) || !Number.isInteger(width) || !Number.isInteger(height) ||
      width <= 0 || height <= 0 || labels.length !== width * height) {
    throw new Error('分割掩膜尺寸或数据无效');
  }
  const hairMask = new Uint8Array(labels.length);
  const faceMask = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] === 1) hairMask[i] = 255;
    if (labels[i] === 3) faceMask[i] = 255;
  }
  return { width, height, hairMask, faceMask };
}

/** 可传入已有的 ImageSegmenter，该实例由调用方管理。 */
export async function segmentHair(canvas, { modelAssetPath = MODEL, segmenter } = {}) {
  if (!canvas || !Number.isInteger(canvas.width) || !Number.isInteger(canvas.height) ||
      canvas.width < 1 || canvas.height < 1) {
    throw new Error('请传入非空画布');
  }
  const model = segmenter ?? await getSegmenter(modelAssetPath);
  const result = model.segment(canvas);
  try {
    const mask = result.categoryMask;
    if (!mask) throw new Error('模型未输出分割类别掩膜');
    if (mask.width !== canvas.width || mask.height !== canvas.height) {
      throw new Error('掩膜与原图尺寸不一致');
    }
    return splitCategoryMask(mask.getAsUint8Array(), mask.width, mask.height);
  } finally {
    result.close();
  }
}

/** 页面销毁或结束批处理时释放由本模块创建的模型。 */
export async function disposeSegmenter() {
  const pending = [...instances.values()];
  instances.clear();
  for (const result of await Promise.allSettled(pending)) {
    if (result.status === 'fulfilled') result.value.close();
  }
}
