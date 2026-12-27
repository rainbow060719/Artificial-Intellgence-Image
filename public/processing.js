function canvasFor(surface) {
  const canvas = document.createElement('canvas');
  canvas.width = surface.width;
  canvas.height = surface.height;
  const pixels = new ImageData(new Uint8ClampedArray(surface.data.buffer), surface.width, surface.height);
  canvas.getContext('2d').putImageData(pixels, 0, 0);
  return canvas;
}

export async function prepareEnhancement(canvas, landmarks, signal) {
  const image = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const result = Promise.withResolvers();
  const worker = new Worker(new URL('./enhance-worker.js', import.meta.url), { type: 'module' });
  const abort = () => result.reject(signal.reason);
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event) => result.resolve(event.data);
    worker.onerror = (event) => {
      event.preventDefault();
      result.reject(new Error(event.message || '增强模块未加载'));
    };
    worker.postMessage({ image, landmarks }, [image.data.buffer]);
    const { surface, before, steps } = await result.promise;
    return {
      canvas: canvasFor(surface),
      before: canvasFor(before),
      steps: steps.map((step) => ({
        label: step.label || step.id,
        value: step.note || (step.ms > 0 ? Math.round(step.ms) + 'ms' : ''),
      })),
    };
  } finally {
    signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}

// 分割模块输出 0/255 字节数组，直接写 alpha，省去亮度扫描和多次像素回读。
export function maskCanvas(mask, width, height, color) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (mask instanceof HTMLCanvasElement) {
    context.drawImage(mask, 0, 0);
  } else {
    const pixels = context.createImageData(width, height);
    for (let i = 0; i < mask.length; i++) pixels.data[i * 4 + 3] = mask[i];
    context.putImageData(pixels, 0, 0);
  }
  context.globalCompositeOperation = 'source-in';
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = 'source-over';
  return canvas;
}
