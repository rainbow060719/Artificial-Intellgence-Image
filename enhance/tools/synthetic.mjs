/**
 * 合成人脸生成器（测试与演示用，无外部素材依赖）
 * 提供：fillRect / syntheticFace / addGaussianNoise / addJpegLikeNoise
 */
export function fillRect(s, x0, y0, x1, y1, rgb) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const p = (y * s.width + x) * 4;
    s.data[p] = rgb[0]; s.data[p + 1] = rgb[1]; s.data[p + 2] = rgb[2]; s.data[p + 3] = 255;
  }
}

/**
 * 画一张正/侧脸。
 * opts: bg, cx, cy, rx, rollDeg, skin, lightDir(-1..1 侧光), noise, aged(皱纹)
 * 返回 { surface, face, landmarks }，landmarks 为 5 点真值（图像坐标）
 */
export function syntheticFace(w = 480, h = 600, opts = {}) {
  const FE = globalThis.FaceEnhance;
  const s = FE.makeSurface(w, h);
  const bg = opts.bg || [96, 112, 132];
  fillRect(s, 0, 0, w, h, bg);
  const cx = opts.cx ?? w * 0.5, cy = opts.cy ?? h * 0.44;
  const rx = opts.rx ?? w * 0.17, ry = rx * (opts.ryFactor ?? 1.3);
  const skin = opts.skin || [224, 178, 148];
  const roll = ((opts.rollDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(roll), sin = Math.sin(roll);
  const light = opts.lightDir ?? 0;

  const put = (x, y, rgb, a = 1) => {
    const px = Math.round(x), py = Math.round(y);
    if (px < 0 || py < 0 || px >= w || py >= h) return;
    const p = (py * w + px) * 4;
    const shade = 1 + light * (px / w - 0.5) * 0.55;
    for (let c = 0; c < 3; c++) s.data[p + c] = s.data[p + c] * (1 - a) + rgb[c] * shade * a;
  };
  const ellipse = (ex, ey, erx, ery, rgb, a = 1) => {
    for (let y = Math.floor(ey - ery); y <= Math.ceil(ey + ery); y++) {
      for (let x = Math.floor(ex - erx); x <= Math.ceil(ex + erx); x++) {
        const dx = (x - ex) / erx, dy = (y - ey) / ery;
        if (dx * dx + dy * dy <= 1) put(x, y, rgb, a);
      }
    }
  };
  const T = (lx, ly) => [cx + cos * lx - sin * ly, cy + sin * lx + cos * ly];

  // 脖子与肩
  ellipse(...T(0, ry * 1.55), rx * 0.52, ry * 0.6, [208, 162, 134]);
  ellipse(...T(0, ry * 2.0), rx * 1.6, ry * 0.55, opts.cloth || [64, 78, 104]);
  // 头发
  ellipse(...T(0, -ry * 0.58), rx * 1.16, ry * 0.9, opts.hair || [42, 33, 30]);
  // 脸
  ellipse(...T(0, 0), rx, ry, skin);
  // 颧骨高光 / 下颌阴影，让轮廓可辨
  ellipse(...T(-rx * 0.34, ry * 0.1), rx * 0.26, ry * 0.14, [238, 196, 168], 0.28);
  ellipse(...T(rx * 0.34, ry * 0.1), rx * 0.26, ry * 0.14, [238, 196, 168], 0.28);
  ellipse(...T(0, ry * 0.78), rx * 0.34, ry * 0.16, [198, 150, 122], 0.3);
  // 眼窝阴影
  for (const sx of [-1, 1]) ellipse(...T(sx * rx * 0.36, -ry * 0.2), rx * 0.21, ry * 0.13, [194, 148, 120], 0.5);
  // 五官
  for (const sx of [-1, 1]) {
    ellipse(...T(sx * rx * 0.36, -ry * 0.2), rx * 0.115, ry * 0.07, [250, 250, 252]);
    ellipse(...T(sx * rx * 0.36, -ry * 0.2), rx * 0.058, ry * 0.058, [56, 40, 32]);
    ellipse(...T(sx * rx * 0.36, -ry * 0.335), rx * 0.16, ry * 0.032, opts.hair || [58, 44, 38], 0.92);
  }
  ellipse(...T(rx * 0.04, ry * 0.06), rx * 0.09, ry * 0.17, [190, 144, 118], 0.42);
  ellipse(...T(0, ry * 0.5), rx * 0.3, ry * 0.1, opts.lip || [176, 92, 88]);
  ellipse(...T(0, ry * 0.47), rx * 0.28, ry * 0.022, [120, 58, 56], 0.85);
  // 皱纹（年龄/纹理，测试高频细节保留）
  if (opts.aged) {
    for (let i = -2; i <= 2; i++) {
      ellipse(...T(i * rx * 0.12, -ry * 0.45), rx * 0.02, ry * 0.09, [176, 132, 108], 0.35);
    }
  }
  if (opts.noise) addGaussianNoise(s, opts.noise, opts.seed || 7);

  const landmarks = [
    T(-0.36 * rx, -0.2 * ry),
    T(0.36 * rx, -0.2 * ry),
    T(0.04 * rx, 0.06 * ry),
    T(-0.28 * rx, 0.5 * ry),
    T(0.28 * rx, 0.5 * ry),
  ].map(([x, y]) => ({ x, y }));

  return { surface: s, face: { cx, cy, rx, ry, roll }, landmarks };
}

export function addGaussianNoise(s, sigma, seed = 1) {
  let st = (seed >>> 0) || 1;
  const rnd = () => {
    st ^= st << 13; st >>>= 0; st ^= st >> 17; st ^= st << 5; st >>>= 0;
    return st / 4294967296;
  };
  for (let i = 0; i < s.data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const u = rnd(), v = rnd();
      const g = Math.sqrt(-2 * Math.log(u + 1e-9)) * Math.cos(2 * Math.PI * v) * sigma;
      s.data[i + c] = s.data[i + c] + g;
    }
  }
  return s;
}

/** 低照度模拟：整体压暗 + 提噪声（等价于高 ISO 夜景） */
export function dim(s, exposure = 0.25, readNoise = 9, seed = 11) {
  for (let i = 0; i < s.data.length; i += 4) {
    for (let c = 0; c < 3; c++) s.data[i + c] *= exposure;
  }
  return addGaussianNoise(s, readNoise, seed);
}

/** 模拟运动模糊（水平方向均值滤波） */
export function motionBlur(s, len = 5) {
  const w = s.width, h = s.height, src = new Uint8ClampedArray(s.data);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < len; k++) {
        const xx = Math.min(w - 1, x + k - (len >> 1));
        const p = (y * w + xx) * 4;
        r += src[p]; g += src[p + 1]; b += src[p + 2];
      }
      const p = (y * w + x) * 4;
      s.data[p] = r / len; s.data[p + 1] = g / len; s.data[p + 2] = b / len;
    }
  }
  return s;
}
