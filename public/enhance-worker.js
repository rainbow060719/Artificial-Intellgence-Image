import './enhance.js';

// 传输像素缓冲区，主线程继续响应换图、历史记录和键盘操作。
self.onmessage = ({ data: { image, landmarks } }) => {
  const engine = self.FaceEnhance;
  // 对齐发生在降采样之后，关键点和增强前的对比图必须使用相同尺寸。
  const raw = engine.downscaleToMax(image, engine.resolveParams('auto').params.maxSide);
  const points = landmarks && engine.landmarksFromMediaPipe(landmarks, raw.width, raw.height);
  const { surface, steps, aligned } = engine.enhance(raw, { preset: 'auto', align: true, landmarks: points });
  steps[0].note = `${image.width}×${image.height} → ${raw.width}×${raw.height}`;
  const before = aligned
    ? engine.warpAffine(raw, aligned.transform.matrix, surface.width, surface.height)
    : raw;
  self.postMessage({ surface, before, steps }, [surface.data.buffer, before.data.buffer]);
};
