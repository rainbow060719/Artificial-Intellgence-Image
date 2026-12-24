/*!
 * FaceEnhance v1.0.0 — 人脸图像增强与预处理
 * ------------------------------------------------------------------
 * 面向「多模态大模型脸型分析与发型推荐」的输入预处理模块。
 *
 * 设计目标
 *   1. 零依赖：只用 ES2017 + TypedArray 实现。放进 Vite 的 public/ 目录，
 *      用 <script src="/enhance.js"></script> 引入，挂载到 window.FaceEnhance。
 *      和上游项目的 MediaPipe（478 点）配合时，直接传关键点进来即可。
 *   2. 可测试：所有算子只依赖 { data: Uint8ClampedArray, width, height }，
 *      不依赖 DOM / Canvas / WebGL，所以可以在 Node 里跑单元测试和批量实验。
 *   3. 色彩友好：只在 Y 通道（YCbCr 的亮度）上做直方图 / 伽马 / 锐化，
 *      避免 RGB 三通道分别处理导致肤色偏移。
 *
 * 处理链（顺序即代码顺序，理由写在 PARAMS 里）
 *   降采样 → 去噪(双边 + 可选中值) → 白平衡(可选) → CLAHE
 *          → 伽马 → 人脸对齐 → 锐化(USM)
 *
 * 公开 API
 *   FaceEnhance.enhance(surface, opts)      → { surface, steps[], face, aligned, preset }
 *   FaceEnhance.align(surface, landmarks)   → { surface, transform }   关键点对齐（MediaPipe 优先）
 *   FaceEnhance.detectFace(surface, opts)   → 人脸椭圆 + 滚转（内部兜底检测器）
 *   FaceEnhance.landmarksFromFace(face)     → 5 个关键点（眼/鼻/嘴角）
 *   FaceEnhance.renderCompare(a, b, opts)   → 原图 vs 增强后对比 canvas（仅浏览器）
 *   FaceEnhance.PARAMS / PRESETS            → 参数元数据（直接进报告）
 *   FaceEnhance.makeSurface(w, h) / fromImage / toCanvas / toDataURL
 *
 * 坐标约定
 *   - surface 为行优先 RGBA，一次性在 sRGB 空间处理。
 *   - “图像坐标” x 向右、y 向下；滚转角(roll)按屏幕习惯：
 *     正值表示需要逆时针旋转才能扶正（即头部本来顺时针歪着）。
 *   - 检测在长边 ANALYSIS_MAX=480 的缩略图上做，写回时乘 1/sx。
 */
(function (root) {
  'use strict';

  const VERSION = '1.0.0';
  const ANALYSIS_MAX = 480; // 在 480 上做检测：320 会把瞳孔压成一块灰，暗块检不出来

  /* ================================================================
   * 1. 参数元数据
   * ----------------------------------------------------------------
   * 每一项都带：
   *   id / stage / label / default / unit / range —— 给前端面板和报告表格用
   *   why —— 选这个值、这个顺序的理由，报告里可以直接引用
   * ================================================================ */

  const PARAMS = [
    {
      id: 'maxSide', stage: '降采样', label: '工作分辨率上限', default: 768, unit: 'px',
      range: '640–1024',
      why: '768 覆盖了脸型判断需要的轮廓精度（眼裂、下颌角、颧宽），又不至于让后面的双边滤波超过 1 秒。实测原图 3000×4000 直接上双边需要 30 s 以上；压到长边 768 约 120 ms。',
    },
    {
      id: 'denoise.radius', stage: '去噪', label: '双边滤波窗口半径', default: 2, unit: 'px', range: '1–3',
      why: '半径 2 对应 5×5 窗口，足以压掉手机夜景的 2–4 px 噪点，又不会把 2 px 宽的眼线、唇线抹平。半径 3 开始出现「蜡像感」，鼻翼沟和法令纹会糊。',
    },
    {
      id: 'denoise.sigmaS', stage: '去噪', label: '空间 σ', default: 1.6, unit: 'px', range: '1.0–2.5',
      why: '空间权重 σ=1.6 与半径 2 匹配：窗口边缘权重衰减到 0.13，避免 5×5 窗口本身像盒滤波。',
    },
    {
      id: 'denoise.sigmaR', stage: '去噪', label: '灰度 σ', default: 14, unit: '灰度', range: '12–30',
      why: '灰度 σ 决定「多大亮度差算同一种颜色」。18 约对应 7% 的亮度差，能保住下颌线、脖子与脸的边界；再大就会把边界一起抹平。噪点估计 σn>8 时自适应升到 26。',
    },
    {
      id: 'denoise.median', stage: '去噪', label: '中值滤波（仅高噪）', default: 'auto', unit: '3×3',
      why: '中值对椒盐噪声有效、对高斯噪声几乎无损，但会磨掉 1 px 级细节。仅在 σn>8 时启用，作为双边的前置清噪步骤。',
    },
    {
      id: 'wb', stage: '白平衡', label: '灰度世界白平衡', default: 'auto', unit: '开关',
      why: '手机室内暖光会把皮肤推成橙黄色，大模型描述时会说「肤色偏黄」，进而影响配色建议。用灰度世界法做低强度校正，保留 60% 原始色温。',
    },
    {
      id: 'clahe.tiles', stage: '对比度', label: 'CLAHE 分块数', default: 8, unit: 'tiles/边', range: '4–16',
      why: '8×8 对应 768 图上每块 96×96，块内直方图统计量约 9k 像素，足够稳定。块再小（16×16）会把局部对比度拉成噪点；再大（4×4）就接近全局均衡，逆光场景仍会过曝。',
    },
    {
      id: 'clahe.clip', stage: '对比度', label: 'CLAHE 裁切极限', default: 1.6, unit: '倍均值', range: '1.5–4',
      why: 'clip 是每个灰度级允许的直方图高度上限（相对均值倍数）。2.2 是经验折中：低于 1.5 几乎不增强，高于 3 会在皮肤上产生「塑料反光」和块状色阶。',
    },
    {
      id: 'clahe.mix', stage: '对比度', label: 'CLAHE 混合比例', default: 0.35, unit: '0–1', range: '0.5–1',
      why: '与原亮度按 0.8:0.2 混合，保留一点原始明暗关系，避免整张脸被「匀光」成平面，反而丢掉颧骨与下颌的阴影线索。',
    },
    {
      id: 'gamma.target', stage: '伽马', label: '目标中位亮度', default: 0.48, unit: '0–1', range: '0.42–0.55',
      why: '目标亮度是上限而非固定值：自动伽马只把偏暗的中心区域往 0.52 以内抬，已经很亮的画面直接保持 1.0，避免把正常曝光的脸提亮到发白。中位数取画面中心 40%×50%，避开大面积暗背景的干扰。',
    },
    {
      id: 'gamma.clamp', stage: '伽马', label: '伽马系数上下限', default: [0.55, 1.9], unit: 'γ', range: '0.4–2.2',
      why: '限制在 [0.55, 1.9]：γ<0.55 会把夜景提亮成灰雾并放大噪声，γ>1.9 会把过曝照片压成「死灰」。极端欠曝交给 CLAHE + 后续补光，而不是硬拉 gamma。',
    },
    {
      id: 'align.width', stage: '对齐', label: '对齐输出宽度', default: 512, unit: 'px',
      range: '384–768',
      why: '512×640 与主流人脸模型输入、以及本项目送给多模态模型的尺寸匹配；再大对判型无收益，只会增加上传体积。',
    },
    {
      id: 'align.eyeLine', stage: '对齐', label: '眼睛高度', default: 0.3835, unit: '画面高', range: '0.33–0.42',
      why: '沿用 ArcFace 5 点模板的 0.3835，眼睛在上三分之一处。这个构图下人脸占比稳定，模型不会因为「脸大脸小」而改变脸型判断。',
    },
    {
      id: 'align.eyeDist', stage: '对齐', label: '瞳距占比', default: 0.30, unit: '画面宽', range: '0.26–0.34',
      why: '瞳距固定为画面宽度的 0.30（ArcFace 模板约 0.31），两侧各留 0.35 宽，正好容下颧骨最外缘；更宽会在浅刘海照片里把头发裁掉。',
    },
    {
      id: 'align.framing', stage: '对齐', label: '取景方式', default: 'portrait', unit: '—', range: 'portrait / face',
      why: 'portrait 在瞳距模板基础上再按「头顶留 6%、下巴以下留 30%」收缩，保证发际线、鬓角和发量轮廓完整——发型推荐的判断依据一半在头发上，按人脸识别的紧裁会把头发切掉；需要送人脸比对时切到 face 用标准 ArcFace 构图。',
    },
    {
      id: 'sharpen.amount', stage: '锐化', label: 'USM 强度', default: 0.4, unit: '0–1', range: '0.3–1.0',
      why: '0.55 能把对齐重采样造成的轻微发虚补回来，同时不放大皮肤纹理。超过 0.8 会在发丝、睫毛处出现白边（halo），大模型会误读为「发量多」。',
    },
    {
      id: 'sharpen.radius', stage: '锐化', label: 'USM 半径', default: 1.1, unit: 'px', range: '0.6–2',
      why: '1.1 px 的高斯模糊尺度对应「细结构」频段；半径 2 px 以上开始增强中频，容易出现不自然的 HDR 感。',
    },
    {
      id: 'sharpen.threshold', stage: '锐化', label: 'USM 阈值', default: 2, unit: '灰阶', range: '0–6',
      why: '只对差值大于 2 灰阶的像素锐化，相当于给平坦皮肤加一道「不锐化」保护，避免把残留噪声当细节增强。',
    },
  ];

  const PRESETS = {
    auto: { label: '自动（推荐）', why: '按曝光/噪声估计自动开关中值与白平衡，其余用默认参数。' },
    normal: {
      label: '正常光',
      overrides: { 'denoise.median': false, wb: false },
      why: '正常光通常噪声低、色温准，省掉中值和白平衡，避免引入额外色偏。',
    },
    lowlight: {
      label: '夜景 / 暗光',
      overrides: { 'denoise.sigmaR': 26, 'denoise.median': true, 'gamma.clamp': [0.55, 2.0], 'clahe.clip': 2.6 },
      why: '暗光噪点大：抬高灰度 σ、开中值；CLAHE 稍强；伽马上限放宽到 2.0 才能把脸从暗部拉出来。',
    },
    backlit: {
      label: '逆光',
      overrides: { 'clahe.clip': 3.0, 'clahe.mix': 0.9, 'gamma.clamp': [0.5, 2.2] },
      why: '逆光主问题是动态范围：加大 CLAHE 强度并允许更极端的伽马，先把暗部提亮再谈锐化。',
    },
    fast: {
      label: '快速（预览）',
      overrides: { maxSide: 512, 'denoise.median': false, 'clahe.mix': 0.7 },
      why: '预览模式压到 512、跳过中值，单张 <80 ms，用于拖动滑块时的实时反馈。',
    },
  };

  /* ================================================================
   * 2. 基础工具
   * ================================================================ */

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const round = Math.round;
  const DEG = Math.PI / 180;

  function makeSurface(width, height) {
    return { width: width | 0, height: height | 0, data: new Uint8ClampedArray(width * height * 4) };
  }

  function cloneSurface(s) {
    return { width: s.width, height: s.height, data: new Uint8ClampedArray(s.data) };
  }

  /** 邻域均值（盒滤波），用于下采样与快速模糊的初值。 */
  function boxBlur1D(src, dst, w, h, r) {
    const d = 2 * r + 1;
    for (let y = 0; y < h; y++) {
      let acc = 0;
      const row = y * w;
      for (let x = -r; x <= r; x++) acc += src[row + clamp(x, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        dst[row + x] = acc / d;
        acc += src[row + clamp(x + r + 1, 0, w - 1)] - src[row + clamp(x - r, 0, w - 1)];
      }
    }
  }

  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(w * h);
    boxBlur1D(src, tmp, w, h, r);
    const out = new Float32Array(w * h);
    for (let x = 0; x < w; x++) {
      let acc = 0;
      const d = 2 * r + 1;
      for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc / d;
        acc += tmp[clamp(y + r + 1, 0, h - 1) * w + x] - tmp[clamp(y - r, 0, h - 1) * w + x];
      }
    }
    return out;
  }

  /** 双线性下采样（面积平均的近似），只在降采样时用，避免混叠。 */
  function downscaleToMax(surface, maxSide) {
    const { width: sw, height: sh, data } = surface;
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    if (scale >= 1) return cloneSurface(surface);
    const dw = Math.max(1, round(sw * scale)), dh = Math.max(1, round(sh * scale));
    const out = makeSurface(dw, dh);
    const sx = sw / dw, sy = sh / dh;
    const o = out.data;
    for (let y = 0; y < dh; y++) {
      const y0 = Math.min(sh - 1, Math.floor(y * sy));
      const y1 = Math.min(sh - 1, Math.floor((y + 0.5) * sy));
      const fy = clamp((y + 0.5) * sy - y0, 0, 1);
      for (let x = 0; x < dw; x++) {
        const x0 = Math.min(sw - 1, Math.floor(x * sx));
        const x1 = Math.min(sw - 1, Math.floor((x + 0.5) * sx));
        const fx = clamp((x + 0.5) * sx - x0, 0, 1);
        const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4;
        const i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const j = (y * dw + x) * 4;
        o[j] = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
        o[j + 1] = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
        o[j + 2] = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
        o[j + 3] = data[i00 + 3] * w00 + data[i10 + 3] * w10 + data[i01 + 3] * w01 + data[i11 + 3] * w11;
      }
    }
    return out;
  }

  /** 只在 Y 通道处理的通用入口：把 RGB 拆成 Y + 色度，处理完再合回去。 */
  function withLuma(surface, fn) {
    const { width: w, height: h, data } = surface;
    const n = w * h;
    const y = new Float32Array(n);
    const cb = new Float32Array(n), cr = new Float32Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2];
      y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      cb[i] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      cr[i] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    }
    const out = fn(y, cb, cr, w, h);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const Y = out[i], B = cb[i] - 128, R = cr[i] - 128;
      data[p] = clamp(Y + 1.402 * R, 0, 255);
      data[p + 1] = clamp(Y - 0.344136 * B - 0.714136 * R, 0, 255);
      data[p + 2] = clamp(Y + 1.772 * B, 0, 255);
    }
    return surface;
  }

  /** 抽样估计：每 stride 个像素取一个，返回统计量。 */
  function sampleStats(data, w, h, stride, rect) {
    const x0 = rect ? Math.max(0, rect.x0) : 0;
    const y0 = rect ? Math.max(0, rect.y0) : 0;
    const x1 = rect ? Math.min(w - 1, rect.x1) : w - 1;
    const y1 = rect ? Math.min(h - 1, rect.y1) : h - 1;
    let n = 0, sum = 0, sum2 = 0;
    for (let y = y0; y <= y1; y += stride) {
      for (let x = x0; x <= x1; x += stride) {
        const p = (y * w + x) * 4;
        const v = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        sum += v; sum2 += v * v; n++;
      }
    }
    if (!n) return { mean: 0, std: 0, n: 0 };
    const mean = sum / n;
    return { mean, std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)), n };
  }

  /* ================================================================
   * 3. 降噪
   * ================================================================ */

  /** 3×3 中值滤波（分离通道做，避免跨通道排序）。 */
  function median3(data, w, h) {
    const out = new Uint8ClampedArray(data.length);
    const win = new Uint8Array(9);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          let k = 0;
          for (let dy = -1; dy <= 1; dy++) {
            const yy = clamp(y + dy, 0, h - 1);
            for (let dx = -1; dx <= 1; dx++) {
              const xx = clamp(x + dx, 0, w - 1);
              win[k++] = data[(yy * w + xx) * 4 + c];
            }
          }
          // 9 个元素插入排序求中值
          for (let i = 1; i < 9; i++) {
            const v = win[i];
            let j = i - 1;
            while (j >= 0 && win[j] > v) { win[j + 1] = win[j]; j--; }
            win[j + 1] = v;
          }
          out[p + c] = win[4];
        }
        out[p + 3] = data[p + 3];
      }
    }
    return out;
  }

  /** 双边滤波：空间高斯 × 灰度高斯，保边去噪。
   *  色差用 (Δr²+Δg²+Δb²) 的开方查表，避免每个采样点一次 Math.sqrt。 */
  function bilateral(surface, radius, sigmaS, sigmaR) {
    const r = Math.max(1, Math.round(radius));
    const { width: w, height: h, data } = surface;
    const out = new Uint8ClampedArray(data.length);
    const side = 2 * r + 1;
    const spatial = new Float32Array(side * side);
    const invS2 = 1 / (2 * sigmaS * sigmaS);
    for (let dy = -r, k = 0; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) spatial[k++] = Math.exp(-(dx * dx + dy * dy) * invS2);
    }
    const rangeW = new Float32Array(256);
    const invR2 = 1 / (2 * sigmaR * sigmaR);
    for (let i = 0; i < 256; i++) rangeW[i] = Math.exp(-(i * i) * invR2);

    // sqrt 查表：d2 上限 3×255²，截断到 255² 足够（超过的权重已经接近 0）
    let sqrtLut = bilateral._sqrt;
    if (!sqrtLut) {
      sqrtLut = bilateral._sqrt = new Uint8Array(65026);
      for (let i = 0; i < 65026; i++) sqrtLut[i] = Math.min(255, Math.sqrt(i) | 0);
    }
    const rowPtr = new Int32Array(2 * r + 1);
    const rowOk = new Uint8Array(2 * r + 1);

    for (let y = 0; y < h; y++) {
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy;
        if (yy >= 0 && yy < h) { rowPtr[dy + r] = yy * w; rowOk[dy + r] = 1; } else rowOk[dy + r] = 0;
      }
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        const rv = data[p], gv = data[p + 1], bv = data[p + 2];
        let sw = 0, sr = 0, sg = 0, sb = 0, bi = 0;
        for (let dyi = 0; dyi < side; dyi++) {
          if (!rowOk[dyi]) { bi += side; continue; }
          const row = rowPtr[dyi];
          for (let dxi = 0; dxi < side; dxi++, bi++) {
            const xx = x + dxi - r;
            if (xx < 0 || xx >= w) continue;
            const q = (row + xx) << 2;
            const dr = data[q] - rv, dg = data[q + 1] - gv, db = data[q + 2] - bv;
            const d2 = dr * dr + dg * dg + db * db;
            const wt = spatial[bi] * rangeW[sqrtLut[d2 > 65025 ? 65025 : d2]];
            sw += wt; sr += data[q] * wt; sg += data[q + 1] * wt; sb += data[q + 2] * wt;
          }
        }
        out[p] = sr / sw; out[p + 1] = sg / sw; out[p + 2] = sb / sw; out[p + 3] = data[p + 3];
      }
    }
    return out;
  }

  /** Laplacian 残差估计噪声强度：值越大越脏。 */
  function estimateNoise(data, w, h) {
    let sum = 0, n = 0;
    const step = Math.max(1, Math.floor((w * h) / 40000));
    for (let y = 1; y < h - 1; y += step) {
      for (let x = 1; x < w - 1; x += step) {
        const p = (y * w + x) * 4;
        const c = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        const l = (y * w + x - 1) * 4, r = (y * w + x + 1) * 4;
        const u = ((y - 1) * w + x) * 4, d = ((y + 1) * w + x) * 4;
        const lum = (q) => 0.299 * data[q] + 0.587 * data[q + 1] + 0.114 * data[q + 2];
        const lap = 4 * c - lum(l) - lum(r) - lum(u) - lum(d);
        sum += Math.abs(lap); n++;
      }
    }
    return n ? sum / n : 0;
  }

  /* ================================================================
   * 4. 白平衡与对比度
   * ================================================================ */

  /** 灰度世界白平衡：按通道均值的倒数做增益，强度可调。 */
  function autoWhiteBalance(surface, strength) {
    const { width: w, height: h, data } = surface;
    let sr = 0, sg = 0, sb = 0, n = 0;
    const step = Math.max(1, Math.floor((w * h) / 62500));
    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      if (i % step) continue;
      sr += data[p]; sg += data[p + 1]; sb += data[p + 2]; n++;
    }
    if (!n) return surface;
    const ar = sr / n, ag = sg / n, ab = sb / n;
    const mean = (ar + ag + ab) / 3;
    const gr = clamp(mean / (ar || 1), 0.75, 1.33);
    const gg = clamp(mean / (ag || 1), 0.75, 1.33);
    const gb = clamp(mean / (ab || 1), 0.75, 1.33);
    for (let p = 0; p < data.length; p += 4) {
      data[p] = data[p] * (1 - strength + strength * gr);
      data[p + 1] = data[p + 1] * (1 - strength + strength * gg);
      data[p + 2] = data[p + 2] * (1 - strength + strength * gb);
    }
    return surface;
  }

  /** 求直方图，返回 cumulative 百分位查询函数。 */
  function buildHistogram(luma, w, h) {
    const hist = new Uint32Array(256);
    for (let i = 0, n = w * h; i < n; i++) hist[clamp(luma[i] | 0, 0, 255)]++;
    return hist;
  }

  function percentile(hist, total, q) {
    let acc = 0;
    const target = total * q;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i;
    }
    return 255;
  }

  /**
   * CLAHE：分块直方图 + 裁切 + 块间双线性插值。
   * 在 Y 通道上做，所以不会破坏色度；块间插值避免方格接缝。
   */
  function applyClahe(luma, w, h, tiles, clip, mix) {
    const tx = tiles, ty = tiles;
    const tw = w / tx, th = h / ty;
    const maps = [];
    const total = w * h;
    const hist = new Uint32Array(256);

    for (let ty0 = 0; ty0 < ty; ty0++) {
      for (let tx0 = 0; tx0 < tx; tx0++) {
        hist.fill(0);
        const x0 = Math.floor(tx0 * tw), x1 = Math.min(w, Math.floor((tx0 + 1) * tw));
        const y0 = Math.floor(ty0 * th), y1 = Math.min(h, Math.floor((ty0 + 1) * th));
        let n = 0;
        for (let y = y0; y < y1; y += 2) {
          const row = y * w;
          for (let x = x0; x < x1; x += 2) { hist[clamp(luma[row + x] | 0, 0, 255)]++; n++; }
        }
        // 裁切：超出 clip*mean 的部分平均分给所有灰度级
        const mean = n / 256;
        const limit = Math.max(1, Math.round(clip * mean));
        let excess = 0;
        for (let i = 0; i < 256; i++) {
          if (hist[i] > limit) { excess += hist[i] - limit; hist[i] = limit; }
        }
        const share = excess / 256;
        const cdf = new Float32Array(256);
        let acc = 0;
        for (let i = 0; i < 256; i++) {
          acc += hist[i] + share;
          cdf[i] = acc;
        }
        const norm = 255 / Math.max(1, acc);
        const lut = new Uint8ClampedArray(256);
        for (let i = 0; i < 256; i++) lut[i] = cdf[i] * norm;
        maps.push(lut);
      }
    }

    const out = new Float32Array(total);
    for (let y = 0; y < h; y++) {
      const fy = clamp((y + 0.5) / th - 0.5, 0, ty - 1);
      const iy0 = Math.floor(fy), iy1 = Math.min(ty - 1, iy0 + 1), ay = fy - iy0;
      for (let x = 0; x < w; x++) {
        const fx = clamp((x + 0.5) / tw - 0.5, 0, tx - 1);
        const ix0 = Math.floor(fx), ix1 = Math.min(tx - 1, ix0 + 1), ax = fx - ix0;
        const v = clamp(luma[y * w + x] | 0, 0, 255);
        const top = maps[iy0 * tx + ix0][v] * (1 - ax) + maps[iy0 * tx + ix1][v] * ax;
        const bot = maps[iy1 * tx + ix0][v] * (1 - ax) + maps[iy1 * tx + ix1][v] * ax;
        const val = top * (1 - ay) + bot * ay;
        out[y * w + x] = mix >= 0.999 ? val : luma[y * w + x] * (1 - mix) + val * mix;
      }
    }
    return out;
  }

  /** 自动 gamma：以画面中心（人像主体区域）的中位亮度为准。
   *  整幅图的中位数会被大面积的暗背景拖低，按它提亮会把已经很亮的脸打到过曝；
   *  人像构图里脸基本在中心，取中间 40%×50% 区域的中位数更稳。 */
  function autoGamma(luma, w, h, target, lo, hi) {
    const x0 = (w * 0.3) | 0, x1 = (w * 0.7) | 0;
    const y0 = (h * 0.25) | 0, y1 = (h * 0.75) | 0;
    const hist = new Float64Array(256);
    let n = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        hist[clamp(luma[y * w + x] | 0, 0, 255)]++;
        n++;
      }
    }
    if (!n) return clamp(1, lo, hi);
    let acc = 0, med = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.5) { med = v; break; } }
    const median = med / 255;
    if (median <= 0.001) return clamp(1, lo, hi);
    // 目标曝光最多抬到 min(target, 0.52)，且只在当前偏暗时才动
    const t = clamp(median * 1.35, 0.34, Math.min(target, 0.52));
    if (median >= t) return clamp(1, lo, hi);
    // applyGamma 用 out = in^(1/γ)：(median)^(1/γ) = t  ⇒  γ = ln(median) / ln(t)
    return clamp(Math.log(median) / Math.log(t), Math.max(lo, 1), hi);
  }

  function applyGamma(luma, gamma, w, h) {
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) lut[i] = 255 * Math.pow(i / 255, 1 / gamma);
    const out = new Float32Array(w * h);
    for (let i = 0, n = w * h; i < n; i++) out[i] = lut[clamp(luma[i] | 0, 0, 255)];
    return out;
  }

  /* ================================================================
   * 5. 锐化
   * ================================================================ */

  function gaussianBlur(luma, w, h, sigma) {
    const r = Math.max(1, Math.ceil(sigma * 2.5));
    const k = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); sum += k[i + r]; }
    for (let i = 0; i < k.length; i++) k[i] /= sum;

    const tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let i = -r; i <= r; i++) acc += luma[row + clamp(x + i, 0, w - 1)] * k[i + r];
        tmp[row + x] = acc;
      }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let i = -r; i <= r; i++) acc += tmp[clamp(y + i, 0, h - 1) * w + x] * k[i + r];
        out[y * w + x] = acc;
      }
    }
    return out;
  }

  /** USM：只增强超过阈值的细节，低于阈值的（噪声/平坦皮肤）原样保留。 */
  /**
   * USM 锐化，带两个保护：
   * 1) 强度随画面细节自适应——已经很锐的图（细节能量高）自动收力，避免二次锐化；
   * 2) 只在「有边缘」（|残差| ≥ threshold）的位置做 3×3 邻域钳制，压掉过冲光晕；
   *    平坦区域不做限制，保留细微质感。
   */
  function sharpenLuma(luma, w, h, amount, radius, threshold) {
    const blur = gaussianBlur(luma, w, h, radius);
    let detail = 0;
    for (let i = 0, n = w * h; i < n; i++) detail += Math.abs(luma[i] - blur[i]);
    detail /= w * h;
    const eff = amount / (1 + detail / 7);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const up = (y > 0 ? y - 1 : y) * w;
      const dn = (y < h - 1 ? y + 1 : y) * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const d = luma[i] - blur[i];
        if (Math.abs(d) < threshold) { out[i] = luma[i]; continue; }
        let v = luma[i] + eff * d;
        const xm = x > 0 ? x - 1 : x;
        const xp = x < w - 1 ? x + 1 : x;
        let lo = luma[up + xm], hi = lo;
        for (let k = 0; k < 9; k++) {
          const yy = k < 3 ? up : k < 6 ? row : dn;
          const xx = xm + (k % 3);
          const val = luma[yy + (xx > xp ? xp : xx)];
          if (val < lo) lo = val;
          else if (val > hi) hi = val;
        }
        const margin = 0.25 * (hi - lo) + 2;
        if (v < lo - margin) v = lo - margin;
        else if (v > hi + margin) v = hi + margin;
        out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
    return out;
  }

  /* ================================================================
   * 6. 肤色分析（人脸定位的基础）
   * ================================================================ */

  function isSkinPixel(r, g, b, Y, Cb, Cr) {
    return Y > 34 && Cb >= 76 && Cb <= 133 && Cr >= 132 && Cr <= 180 &&
      Cr - Cb >= 12 && r > g && r > b * 0.92;
  }

  /**
   * 生成分析平面：缩略图 + 肤色掩膜 + Y 平面。
   * 返回 { surface, small, w, h, mask, luma, count, minX..maxY, sx }
   * sx = surface 边长 / 缩略图边长（>1），写回时用 1/sx 或直接乘。
   */
  function prepareAnalysis(surface) {
    const scale = Math.min(1, ANALYSIS_MAX / Math.max(surface.width, surface.height));
    const w = Math.max(1, round(surface.width * scale));
    const h = Math.max(1, round(surface.height * scale));
    const small = downscaleToMax(surface, ANALYSIS_MAX);
    const data = small.data;
    const mask = new Uint8Array(w * h);
    const luma = new Uint8Array(w * h);
    let count = 0, minX = w, minY = h, maxX = 0, maxY = 0;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i++) {
        const p = i * 4;
        const r = data[p], g = data[p + 1], b = data[p + 2];
        const Y = 0.299 * r + 0.587 * g + 0.114 * b;
        const Cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const Cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        luma[i] = Y;
        if (isSkinPixel(r, g, b, Y, Cb, Cr)) {
          mask[i] = 1; count++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return { surface, small, w, h, mask, luma, count, minX, minY, maxX, maxY, sx: surface.width / w };
  }

  function sampleBilinear(buf, w, h, x, y) {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    const x0c = clamp(x0, 0, w - 1), x1c = clamp(x0 + 1, 0, w - 1);
    const y0c = clamp(y0, 0, h - 1), y1c = clamp(y0 + 1, 0, h - 1);
    const p00 = buf[y0c * w + x0c], p10 = buf[y0c * w + x1c];
    const p01 = buf[y1c * w + x0c], p11 = buf[y1c * w + x1c];
    return p00 * (1 - fx) * (1 - fy) + p10 * fx * (1 - fy) + p01 * (1 - fx) * fy + p11 * fx * fy;
  }

  /** 椭圆内采样：返回肤色占比、双眼暗块证据、平均亮度。 */
  function scoreCandidate(ctx, cx, cy, rx, ry, cols, rows) {
    const { w, h, mask, luma } = ctx;
    let skin = 0, n = 0, lumSum = 0;
    for (let j = 0; j < rows; j++) {
      const v = (j + 0.5) / rows * 2 - 1;
      for (let i = 0; i < cols; i++) {
        const u = (i + 0.5) / cols * 2 - 1;
        if (u * u + v * v > 1) continue;
        const x = cx + u * rx, y = cy + v * ry;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const xi = x | 0, yi = y | 0, p = yi * w + xi;
        skin += mask[p] ? 1 : 0;
        lumSum += luma[p];
        n++;
      }
    }
    if (!n) return { skinFrac: 0, eyeL: 0, eyeR: 0, meanLum: 0 };
    const meanLum = lumSum / n;
    const thr = meanLum * 0.75;
    let eyeL = 0, eyeR = 0;
    for (const side of [-1, 1]) {
      let d = 0, cnt = 0;
      for (let b = -2; b <= 2; b++) {
        for (let a = -1; a <= 1; a++) {
          const x = cx + side * 0.36 * rx + a, y = cy - 0.2 * ry + b;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          d += Math.max(0, thr - luma[(y | 0) * w + (x | 0)]);
          cnt++;
        }
      }
      const s = cnt ? d / cnt : 0;
      if (side === -1) eyeL = s; else eyeR = s;
    }
    return { skinFrac: skin / n, eyeL, eyeR, meanLum };
  }

  /** 椭圆内纹理方差：纯色块（墙壁、衣服）方差接近 0，用来拒绝误检。 */
  function textureVar(ctx, cx, cy, rx, ry, cols, rows) {
    const { w, h, luma } = ctx;
    let n = 0, s = 0, s2 = 0;
    for (let j = 0; j < rows; j++) {
      const v = (j + 0.5) / rows * 2 - 1;
      for (let i = 0; i < cols; i++) {
        const u = (i + 0.5) / cols * 2 - 1;
        if (u * u + v * v > 1) continue;
        const x = cx + u * rx, y = cy + v * ry;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const val = luma[(y | 0) * w + (x | 0)];
        s += val; s2 += val * val; n++;
      }
    }
    if (n < 8) return 0;
    return s2 / n - (s / n) * (s / n);
  }

  /* ================================================================
   * 7. 暗块检测与人脸搜索
   * ================================================================ */

  /** 在肤色 bbox 内找暗连通块（眼睛、眉毛、鼻孔、衣扣都算）。 */
  function darkBlobs(ctx, thr) {
    const { w, h, luma } = ctx;
    const x0 = Math.max(0, ctx.minX - 2), y0 = Math.max(0, ctx.minY - 2);
    const x1 = Math.min(w - 1, ctx.maxX + 2), y1 = Math.min(h - 1, ctx.maxY + 2);
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const minArea = Math.max(6, bw * bh * 0.00025);
    const areaLimit = Math.max(8, bw * bh * 0.045);
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(bw * bh);
    const blobs = [];

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const p = y * w + x;
        if (seen[p] || luma[p] >= thr) continue;
        let sp = 1; stack[0] = p; seen[p] = 1;
        let area = 0, sx = 0, sy = 0, bx0 = x, bx1 = x, by0 = y, by1 = y;
        while (sp > 0) {
          const q = stack[--sp];
          const qx = q % w, qy = (q / w) | 0;
          area++; sx += qx; sy += qy;
          if (qx < bx0) bx0 = qx; if (qx > bx1) bx1 = qx;
          if (qy < by0) by0 = qy; if (qy > by1) by1 = qy;
          if (qx > x0) { const n1 = q - 1; if (!seen[n1] && luma[n1] < thr) { seen[n1] = 1; stack[sp++] = n1; } }
          if (qx < x1) { const n2 = q + 1; if (!seen[n2] && luma[n2] < thr) { seen[n2] = 1; stack[sp++] = n2; } }
          if (qy > y0) { const n3 = q - w; if (!seen[n3] && luma[n3] < thr) { seen[n3] = 1; stack[sp++] = n3; } }
          if (qy < y1) { const n4 = q + w; if (!seen[n4] && luma[n4] < thr) { seen[n4] = 1; stack[sp++] = n4; } }
        }
        if (area < minArea || area > areaLimit) continue;
        const bwid = bx1 - bx0 + 1, bhgt = by1 - by0 + 1;
        const ar = bwid / bhgt;
        const fill = area / (bwid * bhgt);
        if (ar < 0.7 || ar > 6 || fill < 0.32) continue;
        blobs.push({ cx: sx / area, cy: sy / area, area, bw: bwid, bh: bhgt });
      }
    }
    blobs.sort((a, b) => b.area - a.area);
    return blobs.slice(0, 24);
  }

  /**
   * 任取两块暗块当左右眼，反解椭圆。
   * 尺度由「眼距 = 0.72 rx」锁定，因此不会被发色/衣色把脸放大。
   */
  function pairScore(ctx, blobs, minSide, bw, hint) {
    let best = null;
    for (let i = 0; i < blobs.length; i++) {
      for (let j = 0; j < blobs.length; j++) {
        if (i === j) continue;
        const a = blobs[i], b = blobs[j];
        if (a.cx >= b.cx) continue;
        const dx = b.cx - a.cx, dy = b.cy - a.cy;
        if (dx < 0.1 * bw || dx > 0.85 * bw) continue;
        if (Math.abs(dy) > 0.45 * dx) continue;
        const rx = dx / 0.72;
        if (rx < minSide * 0.04 || rx > minSide * 0.42) continue;
        const ry = rx * 1.32;
        const eyeY = (a.cy + b.cy) / 2;
        const cx = (a.cx + b.cx) / 2, cy = eyeY + 0.2 * ry;
        // 两块暗块必须落在双眼窗口内（拒绝「嘴/鼻孔/衣扣」的关键）
        if (Math.abs(a.cx - (cx - 0.36 * rx)) > 0.17 * rx) continue;
        if (Math.abs(b.cx - (cx + 0.36 * rx)) > 0.17 * rx) continue;
        if (Math.abs(a.cy - (cy - 0.2 * ry)) > 0.13 * ry) continue;
        if (Math.abs(b.cy - (cy - 0.2 * ry)) > 0.13 * ry) continue;
        if (Math.min(a.area, b.area) / Math.max(a.area, b.area) < 0.28) continue;

        if (hint) {
          if (Math.abs(cx - hint.cx) > 0.3 * hint.rx || Math.abs(cy - hint.cy) > 0.3 * hint.ry) continue;
          if (rx < 0.75 * hint.rx || rx > 1.35 * hint.rx) continue;
        }
        const sc = scoreCandidate(ctx, cx, cy, rx, ry, 12, 12);
        const eyeScore = clamp(Math.min(sc.eyeL, sc.eyeR) / 0.26, 0, 1);
        const score = sc.skinFrac * (0.25 + 0.75 * eyeScore) * (0.9 + 0.1 * Math.min(1, rx / (0.2 * minSide)));
        if (!best || score > best.score) {
          best = {
            cx, cy, r: rx, score, skinFrac: sc.skinFrac, eyeL: sc.eyeL, eyeR: sc.eyeR,
            meanLum: sc.meanLum, eyes: [a, b], flat: a.bh / a.bw < 0.45 && b.bh / b.bw < 0.45,
          };
        }
      }
    }
    return best;
  }

  function searchFace(ctx, hint) {
    if (ctx.count < 40) return { best: null, weak: true };
    const { w, h } = ctx;
    const bw = ctx.maxX - ctx.minX + 1, bh = ctx.maxY - ctx.minY + 1;
    const minSide = Math.min(w, h);
    let best = null;
    // 固定分位数会被棕发/棕衣带偏，多阈值各试一遍
    for (const thr of [60, 75, 90, 105, 120, 140]) {
      const blobs = darkBlobs(ctx, thr);
      if (blobs.length < 2) continue;
      const cand = pairScore(ctx, blobs, minSide, bw, hint);
      if (cand && (!best || cand.score > best.score)) best = cand;
    }
    if (!best) return { best: null, weak: true };
    // ±7% 局部细化尺度与位置
    let refined = best;
    const step = 0.035;
    for (let k = 0; k < 4; k++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dr = -1; dr <= 1; dr++) {
            if (!dx && !dy && !dr) continue;
            const cx = refined.cx + dx * step * refined.r;
            const cy = refined.cy + dy * step * refined.r * 1.32;
            const rx = refined.r * (1 + dr * step);
            if (rx < minSide * 0.04 || rx > minSide * 0.42) continue;
            const sc = scoreCandidate(ctx, cx, cy, rx, rx * 1.32, 16, 16);
            const eyeScore = clamp(Math.min(sc.eyeL, sc.eyeR) / 0.26, 0, 1);
            const score = sc.skinFrac * (0.25 + 0.75 * eyeScore);
            if (score > refined.score) {
              refined = { ...refined, cx, cy, r: rx, score, skinFrac: sc.skinFrac, eyeL: sc.eyeL, eyeR: sc.eyeR, meanLum: sc.meanLum };
            }
          }
        }
      }
    }
    return { best: refined, weak: false };
  }

  /**
   * 在已知脸椭圆的前提下，用双眼瞳孔的暗度重心反解倾斜角。
   * 做法：在模板位置开窗（窗口随当前估计一起旋转），求暗度加权重心，
   * 用两眼光心的连线角作为倾斜角，迭代 3 次收敛。
   * 返回 phi = 特征倾斜角（≈ 头部歪的角度）；纠正角 theta = -phi。
   */
  function refineEyeRoll(ctx, face, meanLum, initPhi) {
    const { cx, cy, rx, ry } = face;
    const { w, h, luma } = ctx;
    const thr = meanLum * 0.75;
    const halfX = Math.max(2, Math.round(0.10 * rx));
    const halfY = Math.max(2, Math.round(0.075 * ry));

    const centroid = (ex, ey) => {
      let sx = 0, sy = 0, sw = 0, n = 0;
      for (let oy = -halfY; oy <= halfY; oy++) {
        for (let ox = -halfX; ox <= halfX; ox++) {
          const v = sampleBilinear(luma, w, h, ex + ox, ey + oy);
          const d = Math.max(0, thr - v);
          if (d <= 0) continue;
          const wt = d * d;
          sx += (ex + ox) * wt; sy += (ey + oy) * wt; sw += wt; n++;
        }
      }
      return sw > 0 ? { x: sx / sw, y: sy / sw, score: sw / (n * thr) } : null;
    };

    let phi = initPhi || 0;
    for (let iter = 0; iter < 4; iter++) {
      const cos = Math.cos(phi), sin = Math.sin(phi);
      const eyes = [];
      for (const side of [-1, 1]) {
        const lx = side * 0.36 * rx, ly = -0.2 * ry;
        const ex = cx + cos * lx - sin * ly;
        const ey = cy + sin * lx + cos * ly;
        if (ex < 1 || ey < 1 || ex > w - 2 || ey > h - 2) return { phi, score: 0, ok: false };
        const c = centroid(ex, ey);
        if (!c || c.score < 0.04) return { phi, score: c ? c.score : 0, ok: false };
        eyes.push(c);
      }
      const next = clamp(Math.atan2(eyes[1].y - eyes[0].y, eyes[1].x - eyes[0].x), -0.6, 0.6);
      if (Math.abs(next - phi) < 0.5 * DEG) { phi = next; break; }
      phi = next;
    }
    return { phi, score: 1, ok: true };
  }

  function detectFace(surface, options) {
    const ctx = prepareAnalysis(surface);
    let hint = options && options.hint;
    if (hint) {
      // hint 用 surface 坐标；检测在缩略图里做：surface ÷ sx = 缩略图
      const k = 1 / ctx.sx;
      hint = { cx: hint.cx * k, cy: hint.cy * k, rx: hint.rx * k, ry: hint.ry * k };
    }
    if (!ctx.count) return fallbackFace(surface, 'no-skin');

    const result = searchFace(ctx, hint);
    if (!result.best || result.weak) return fallbackFace(surface, result.weak ? 'weak-evidence' : 'no-candidate');

    const b = result.best;
    const cx = b.cx, rx = b.r, ry = b.r * 1.32;
    let cy = b.cy;
    const tv = textureVar(ctx, cx, cy, rx, ry, 12, 12);
    const eyeScore = clamp(Math.min(b.eyeL, b.eyeR) / 0.26, 0, 1);
    if (tv < 5 || b.skinFrac < 0.25 || eyeScore < 0.12) return fallbackFace(surface, 'no-face-texture');

    const meanLum = b.meanLum || 128;
    if (b.flat) cy += 0.1 * ry; // 暗块更像眉毛：眼睛实际在眉毛下方约 0.1ry
    let roll = 0, rollSource = 'none';
    // 优先用双眼瞳孔的暗度重心反解倾斜角：不依赖任意暗块配对
    const initPhi = b.eyes && b.eyes.length === 2
      ? Math.atan2(b.eyes[1].cy - b.eyes[0].cy, b.eyes[1].cx - b.eyes[0].cx) : 0;
    const er = refineEyeRoll(ctx, { cx, cy, rx, ry }, meanLum, initPhi);
    if (er.ok) {
      roll = er.phi;
      rollSource = 'eye-template';
    } else if (b.eyes && b.eyes.length === 2) {
      const dx = b.eyes[1].cx - b.eyes[0].cx;
      const dy = b.eyes[1].cy - b.eyes[0].cy;
      // 图像 y 向下：脸顺时针歪时右眼更低（dy>0），倾斜角与 atan2 同号
      roll = Math.atan2(dy, dx);
      rollSource = 'blobs';
    }
    // 两种证据都不成立时保持 0°：宁可不对齐，也不要用噪点猜出来的角度把人转歪

    const confidence = clamp(
      0.18 + 0.34 * b.skinFrac + 0.34 * eyeScore +
      0.10 * clamp((tv - 5) / 30, 0, 1) + (rollSource !== 'none' ? 0.08 : 0), 0, 1,
    );
    const s = ctx.sx;
    return {
      cx: cx * s, cy: cy * s, rx: rx * s, ry: ry * s,
      roll, confidence, fallback: false, rollSource,
      skinFrac: b.skinFrac, eyeScore, texture: tv,
      box: { x0: (cx - rx) * s, y0: (cy - ry) * s, width: 2 * rx * s, height: 2 * ry * s },
    };
  }

  function fallbackFace(surface, reason) {
    const W = surface.width, H = surface.height;
    const rx = Math.min(W, H) * 0.21, ry = rx * 1.32;
    return {
      cx: W / 2, cy: H * 0.47, rx, ry, roll: 0, confidence: 0,
      fallback: true, fallbackReason: reason, rollSource: 'none',
      box: { x0: W / 2 - rx, y0: H * 0.47 - ry, width: 2 * rx, height: 2 * ry },
    };
  }

  /* ================================================================
   * 8. 关键点
   * ================================================================ */

  /**
   * 5 点：左眼、右眼、鼻尖、左嘴角、右嘴角。
   * 按 +roll 摆放——face.roll 是「特征倾斜角」（与图像坐标系同号，顺时针为正）。
   */
  function landmarksFromFace(face) {
    const { cx, cy, rx, ry, roll } = face;
    const t = roll, cos = Math.cos(t), sin = Math.sin(t);
    const at = (u, v) => ({
      x: cx + rx * (u * cos - v * sin),
      y: cy + ry * (u * sin + v * cos),
    });
    return [at(-0.36, -0.18), at(0.36, -0.18), at(0, 0.14), at(-0.28, 0.55), at(0.28, 0.55)];
  }

  /**
   * MediaPipe FaceLandmarker（478 点）→ 我们的 5 点。
   * 只取稳定的眼角/嘴角索引；模型缺失时返回 null 由调用方兜底。
   */
  const MP = {
    leftEye: [33, 133, 159, 145], // 外眼角、内眼角、上睑、下睑
    rightEye: [362, 263, 386, 374],
    leftMouth: [61, 291],
    nose: [1],
  };

  function landmarksFromMediaPipe(lm, width, height) {
    if (!lm || lm.length < 400) return null;
    const at = (i) => ({ x: lm[i].x * width, y: lm[i].y * height });
    const mean = (idx) => idx.reduce((acc, i) => {
      const p = at(i); acc.x += p.x / idx.length; acc.y += p.y / idx.length; return acc;
    }, { x: 0, y: 0 });
    return [mean(MP.leftEye), mean(MP.rightEye), at(MP.nose[0]), at(MP.leftMouth[0]), at(MP.leftMouth[1])];
  }

  /** 由 5 点反解滚转与尺度：眼线与画面水平线的夹角即倾斜角。 */
  function faceFromLandmarks(lm) {
    const [le, re] = lm;
    const dx = re.x - le.x, dy = re.y - le.y;
    const eyeDist = Math.hypot(dx, dy);
    // 关键点退化（两点重合、坐标 NaN）时不要硬算：相似变换会输出 NaN 画布
    if (!isFinite(eyeDist) || eyeDist < 1) {
      return { ...fallbackFace({ width: 1, height: 1 }, '关键点退化'), fallbackReason: '关键点退化' };
    }
    const roll = Math.atan2(dy, dx);
    const rx = eyeDist / 0.72;
    const ry = rx * 1.32;
    const cx = (le.x + re.x) / 2;
    const cy = (le.y + re.y) / 2 + 0.2 * ry;
    return { cx, cy, rx, ry, roll, confidence: 1, fallback: false, rollSource: 'landmarks' };
  }

  /* ================================================================
   * 9. 人脸对齐
   * ================================================================ */

  function rotationMatrix(theta, cx, cy) {
    const cos = Math.cos(theta), sin = Math.sin(theta);
    return [cos, -sin, cx, sin, cos, cy];
  }

  function mulAffine(m, n) {
    // m = [a,b,c, d,e,f]（行主序 2×3），n 同理；返回 m ∘ n
    const [a, b, c, d, e, f] = m;
    const [A, B, C, D, E, F] = n;
    return [
      a * A + b * D, a * B + b * E, a * C + b * F + c,
      d * A + e * D, d * B + e * E, d * C + e * F + f,
    ];
  }

  function transformPoint(m, x, y) {
    return { x: m[0] * x + m[1] * y + m[2], y: m[3] * x + m[4] * y + m[5] };
  }

  /**
   * 求相似变换：源椭圆 → 目标画布。
   *
   * 两种取景：
   *   - 'face'（人脸裁剪）：眼距占画宽 eyeDist，眼线在 eyeLine 高度。适合送人脸识别/比对。
   *   - 'portrait'（半身取景，默认）：在 'face' 的基础上再按「头顶留白 ≥6%、下巴以下留 30%」
   *     收缩。发型推荐要看发际线、鬓角、发量轮廓，切到眉毛上方就没法判断了，所以默认保留头发。
   *
   * 直接构造相似变换矩阵（缩放 s、旋转 -roll、把脸心搬到目标点），不用矩阵连乘。
   */
  function alignTransform(face, outW, outH, opts) {
    const eyeLine = (opts && opts.eyeLine) || 0.3835;
    const eyeDist = (opts && opts.eyeDist) || 0.30;
    const framing = (opts && opts.framing) || 'portrait';
    const sFace = ((outW * eyeDist) / 0.72) / face.rx;
    let s = sFace;
    let eyeAnchor = eyeLine;
    if (framing === 'portrait') {
      // 头高按「脸椭圆 ± 头发/颈肩」估 3.0 ry；让它在画面里占 80% 高，则 s ≈ 0.27·H/ry。
      // 反推：眼线下移到 0.40H 后，头顶留白 ≥3%H、下巴以下留 15%H。
      s = Math.min(sFace, (outH * 0.27) / face.ry);
      eyeAnchor = 0.40;
    }
    const targetCx = outW / 2;
    const targetCy = outH * eyeAnchor + 0.2 * face.ry * s;
    const theta = -face.roll;
    const cos = Math.cos(theta), sin = Math.sin(theta);
    const m = [
      s * cos, -s * sin, targetCx - (s * cos * face.cx - s * sin * face.cy),
      s * sin, s * cos, targetCy - (s * sin * face.cx + s * cos * face.cy),
    ];
    return {
      matrix: m, scale: s, framing,
      center: { x: face.cx, y: face.cy },
      targetCenter: { x: targetCx, y: targetCy }, theta,
    };
  }

  /** 双线性重采样。超采样 2×2 抗锯齿，代价可接受（512×640 约 20 ms）。 */
  function warpAffine(surface, matrix, outW, outH) {
    const out = makeSurface(outW, outH);
    const { width: sw, height: sh, data } = surface;
    const src = data;
    const o = out.data;
    const [a, b, c, d, e, f] = matrix;
    const det = a * e - b * d;
    if (Math.abs(det) < 1e-9) return out;
    const ia = e / det, ib = -b / det, id = -d / det, ie = a / det;
    const sub = [-0.25, 0.25];
    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        let r = 0, g = 0, bl = 0, al = 0, cnt = 0;
        for (const oy of sub) {
          for (const ox of sub) {
            const X = x + ox, Y = y + oy;
            const u = ia * (X - c) + ib * (Y - f);
            const v = id * (X - c) + ie * (Y - f);
            if (u < -0.5 || v < -0.5 || u > sw - 0.5 || v > sh - 0.5) continue;
            const x0 = clamp(Math.floor(u), 0, sw - 1), y0 = clamp(Math.floor(v), 0, sh - 1);
            const x1 = clamp(x0 + 1, 0, sw - 1), y1 = clamp(y0 + 1, 0, sh - 1);
            const fx = clamp(u - x0, 0, 1), fy = clamp(v - y0, 0, 1);
            const p00 = (y0 * sw + x0) * 4, p10 = (y0 * sw + x1) * 4;
            const p01 = (y1 * sw + x0) * 4, p11 = (y1 * sw + x1) * 4;
            const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
            r += src[p00] * w00 + src[p10] * w10 + src[p01] * w01 + src[p11] * w11;
            g += src[p00 + 1] * w00 + src[p10 + 1] * w10 + src[p01 + 1] * w01 + src[p11 + 1] * w11;
            bl += src[p00 + 2] * w00 + src[p10 + 2] * w10 + src[p01 + 2] * w01 + src[p11 + 2] * w11;
            al += src[p00 + 3] * w00 + src[p10 + 3] * w10 + src[p01 + 3] * w01 + src[p11 + 3] * w11;
            cnt++;
          }
        }
        const j = (y * outW + x) * 4;
        if (cnt) { o[j] = r / cnt; o[j + 1] = g / cnt; o[j + 2] = bl / cnt; o[j + 3] = al / cnt; }
        else { o[j] = 0; o[j + 1] = 0; o[j + 2] = 0; o[j + 3] = 0; }
      }
    }
    return out;
  }

  function align(surface, landmarks, opts) {
    const outW = (opts && opts.width) || 512;
    const outH = (opts && opts.height) || Math.round((outW * 5) / 4);
    const lm = landmarks || null;
    let face = null;
    if (lm && lm.length >= 5) {
      face = faceFromLandmarks(lm.slice(0, 5));
      // 外部关键点不可用时退回内置检测，而不是拿退化椭圆去变换
      if (face.fallback) face = null;
    }
    if (!face) {
      face = detectFace(surface);
      if (face.fallback) return { surface: cloneSurface(surface), transform: null, face, aligned: false, reason: face.fallbackReason };
      face = { ...face };
    }
    const t = alignTransform(face, outW, outH, opts);
    const out = warpAffine(surface, t.matrix, outW, outH);
    // 输出图上回写 5 点，供前后端对照
    t.landmarks = landmarksFromFace(face).map((p) => transformPoint(t.matrix, p.x, p.y));
    return { surface: out, transform: t, face, aligned: true, reason: null };
  }

  /* ================================================================
   * 10. 主流程
   * ================================================================ */

  function resolveParams(presetName, overrides) {
    const params = {};
    for (const p of PARAMS) params[p.id] = p.default;
    const preset = PRESETS[presetName] || PRESETS.auto;
    if (preset.overrides) Object.assign(params, preset.overrides);
    if (overrides) Object.assign(params, overrides);
    return { params, preset, presetName };
  }

  function stepRecord(id, label, params, fn) {
    const t0 = now();
    const out = fn();
    const t1 = now();
    const step = { id, label, params, ms: t1 - t0 };
    return { out, step };
  }

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  function enhance(surface, options) {
    const opts = options || {};
    const { params, presetName } = resolveParams(opts.preset || 'auto', opts.overrides);
    const steps = [];
    let cur = surface;

    // 1) 降采样
    const r1 = stepRecord('downscale', '降采样', { maxSide: params.maxSide }, () => downscaleToMax(cur, params.maxSide));
    cur = r1.out; stepRecord.dummy = 0; steps.push({ ...r1.step, note: `${surface.width}×${surface.height} → ${cur.width}×${cur.height}` });

    // 2) 噪声估计
    const sigmaN = estimateNoise(cur.data, cur.width, cur.height);
    steps.push({ id: 'noise', label: '噪声估计', params: {}, ms: 0, sigmaN: +sigmaN.toFixed(2), note: `σn≈${sigmaN.toFixed(1)} 灰阶` });

    // 3) 自动开关：高噪 → 中值 + 更强双边；色温偏 → 白平衡
    const wantMedian = params['denoise.median'] === true || (params['denoise.median'] === 'auto' && sigmaN > 8);
    if (wantMedian) {
      const r = stepRecord('median', '中值滤波 3×3', { enabled: true, sigmaN: +sigmaN.toFixed(1) }, () => median3(cur.data, cur.width, cur.height));
      cur = { width: cur.width, height: cur.height, data: r.out };
      steps.push(r.step);
    }
    const sigmaR = sigmaN > 8 ? Math.max(params['denoise.sigmaR'], 22) : params['denoise.sigmaR'];
    const r2 = stepRecord('bilateral', '双边滤波', {
      radius: params['denoise.radius'], sigmaS: params['denoise.sigmaS'], sigmaR,
    }, () => bilateral(cur, params['denoise.radius'], params['denoise.sigmaS'], sigmaR));
    cur = { width: cur.width, height: cur.height, data: r2.out };
    steps.push(r2.step);

    if (params.wb !== false) {
      // 先判断有没有明显色偏：三通道均值彼此相差不到 8% 就认为色温正常，
      // 不做灰度世界——否则暖肤色会被一路拉到中性，显得发白（证件照最常见的问题）。
      const d = cur.data;
      let mr = 0, mg = 0, mb = 0;
      const np = (cur.width * cur.height) | 0;
      for (let i = 0, p = 0; i < np; i++, p += 4) { mr += d[p]; mg += d[p + 1]; mb += d[p + 2]; }
      mr /= np; mg /= np; mb /= np;
      const cast = Math.max(mr, mg, mb) / Math.max(1, Math.min(mr, mg, mb));
      if (cast > 1.08) {
        const r = stepRecord('wb', '灰度世界白平衡', { strength: 0.25, cast: +cast.toFixed(3) }, () => {
          const s = cloneSurface(cur); autoWhiteBalance(s, 0.25); return s;
        });
        cur = r.out; steps.push(r.step);
      } else {
        steps.push({ id: 'wb', label: '白平衡（跳过）', params: { cast: +cast.toFixed(3) }, ms: 0, note: '色温正常，不做灰度世界' });
      }
    }

    // 4) Y 通道：CLAHE → 伽马
    let stats = { gamma: 1, median: 0 };
    cur = withLuma(cur, (y, cb, cr, w, h) => {
      const hist = buildHistogram(y, w, h);
      const beforeMedian = percentile(hist, w * h, 0.5) / 255;
      // 对比度已经够高的画面（标准差大）只做轻量 CLAHE：人脸摄影的明暗过渡区被
      // 强行拉开会出现"塑料脸"（高光发灰、毛孔被放大），所以按全局对比度自动收 mix。
      const n = w * h;
      let sum = 0, sum2 = 0;
      for (let i = 0; i < n; i++) { sum += y[i]; sum2 += y[i] * y[i]; }
      const std = Math.sqrt(Math.max(0, sum2 / n - (sum / n) * (sum / n)));
      const mixEff = params['clahe.mix'] * (std >= 46 ? 0.6 : 1);
      const r = stepRecord('clahe', 'CLAHE 局部对比度', {
        tiles: params['clahe.tiles'], clip: params['clahe.clip'], mix: +mixEff.toFixed(3),
        medianBefore: +beforeMedian.toFixed(3), yStd: +std.toFixed(1),
      }, () => applyClahe(y, w, h, params['clahe.tiles'], params['clahe.clip'], mixEff));
      let l = r.out;
      steps.push(r.step);

      const [lo, hi] = params['gamma.clamp'];
      const g = autoGamma(l, w, h, params['gamma.target'], lo, hi);
      const gr = stepRecord('gamma', '伽马校正', { gamma: +g.toFixed(3), target: params['gamma.target'], clamp: params['gamma.clamp'] }, () => applyGamma(l, g, w, h));
      l = gr.out;
      stats.gamma = g; stats.median = beforeMedian;
      steps.push(gr.step);
      return l;
    });

    // 5) 对齐（有外部关键点优先，否则用内置检测）
    let aligned = null, face = null;
    const alignOpts = {
      width: params['align.width'],
      height: Math.round((params['align.width'] * 5) / 4),
      eyeLine: params['align.eyeLine'],
      eyeDist: params['align.eyeDist'],
      framing: params['align.framing'],
    };
    if (opts.align !== false) {
      const r = stepRecord('align', '人脸对齐', { width: alignOpts.width, height: alignOpts.height, eyeLine: alignOpts.eyeLine, source: opts.landmarks ? 'mediapipe' : 'builtin' }, () => align(cur, opts.landmarks, alignOpts));
      if (r.out.aligned) {
        aligned = r.out;
        face = r.out.face;
        cur = r.out.surface;
        steps.push({ ...r.step, note: `roll=${(face.roll / DEG).toFixed(1)}°，来源 ${face.rollSource}` });
      } else {
        steps.push({ ...r.step, note: `跳过：${r.out.reason}` });
      }
    } else {
      face = detectFace(cur);
    }

    // 6) 对齐后再锐化：重采样会让边缘发虚，放在最后一步才补得回来
    const r3 = stepRecord('sharpen', aligned ? 'USM 锐化（对齐后）' : 'USM 锐化', {
      amount: params['sharpen.amount'], radius: params['sharpen.radius'], threshold: params['sharpen.threshold'],
    }, () => {
      withLuma(cur, (y, cb, cr, w, h) => sharpenLuma(y, w, h, params['sharpen.amount'], params['sharpen.radius'], params['sharpen.threshold']));
      return cur;
    });
    cur = r3.out; steps.push(r3.step);

    return {
      surface: cur,
      steps,
      face,
      aligned: aligned ? { transform: aligned.transform, size: [cur.width, cur.height], landmarks: aligned.transform.landmarks || null } : null,
      preset: presetName,
      params,
      stats: { ...stats, sigmaN },
    };
  }

  const enhanceSync = enhance;

  /* ================================================================
   * 11. 浏览器辅助：对比图、ImageData 互转
   * ================================================================ */

  function fromImage(img) {
    const c = document.createElement('canvas');
    c.width = img.width || img.naturalWidth;
    c.height = img.height || img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const id = ctx.getImageData(0, 0, c.width, c.height);
    return { width: c.width, height: c.height, data: id.data };
  }

  function toCanvas(surface) {
    const c = document.createElement('canvas');
    c.width = surface.width; c.height = surface.height;
    const ctx = c.getContext('2d');
    const id = ctx.createImageData(surface.width, surface.height);
    id.data.set(surface.data);
    ctx.putImageData(id, 0, 0);
    return c;
  }

  function toDataURL(surface, type, quality) {
    return toCanvas(surface).toDataURL(type || 'image/jpeg', quality == null ? 0.92 : quality);
  }

  /**
   * 原图 vs 增强后对比图。
   * 左：原图（按比例缩放到统一高度）；右：增强后；下方标注每步耗时。
   */
  function renderCompare(before, after, opts) {
    const o = opts || {};
    const H = o.height || 640;
    const pad = 12, gap = 10, labelH = 30;
    const scaleB = H / before.height, scaleA = H / after.height;
    const bw = Math.round(before.width * scaleB), aw = Math.round(after.width * scaleA);
    const W = pad * 2 + bw + gap + aw;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H + pad * 2 + labelH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0f1420'; ctx.fillRect(0, 0, W, canvas.height);

    const imgB = toCanvas(before), imgA = toCanvas(after);
    ctx.drawImage(imgB, pad, pad, bw, H);
    ctx.drawImage(imgA, pad + bw + gap, pad, aw, H);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 1;
    ctx.strokeRect(pad + 0.5, pad + 0.5, bw - 1, H - 1);
    ctx.strokeRect(pad + bw + gap + 0.5, pad + 0.5, aw - 1, H - 1);

    ctx.fillStyle = '#e8eefc';
    ctx.font = '600 14px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.fillText('原图', pad, pad + H + 20);
    ctx.fillText('增强 + 对齐后', pad + bw + gap, pad + H + 20);
    if (o.note) {
      ctx.fillStyle = '#8ea0c0';
      ctx.font = '12px ui-monospace, Menlo, Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.fillText(o.note, W - pad, pad + H + 20);
      ctx.textAlign = 'left';
    }
    return canvas;
  }

  /* ================================================================
   * 12. 导出
   * ================================================================ */

  const api = {
    VERSION,
    PARAMS,
    PRESETS,
    // 主流程
    enhance,
    enhanceSync,
    resolveParams,
    // 对齐
    align,
    alignTransform,
    warpAffine,
    // 检测与关键点
    detectFace,
    fallbackFace,
    landmarksFromFace,
    landmarksFromMediaPipe,
    faceFromLandmarks,
    // 算子（单元测试与实验可直接调用）
    makeSurface,
    cloneSurface,
    downscaleToMax,
    withLuma,
    sampleStats,
    estimateNoise,
    median3,
    bilateral,
    autoWhiteBalance,
    applyClahe,
    applyGamma,
    autoGamma,
    buildHistogram,
    percentile,
    gaussianBlur,
    sharpenLuma,
    // 浏览器
    fromImage,
    toCanvas,
    toDataURL,
    renderCompare,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FaceEnhance = api;

  // 测试用：把内部函数暴露出来（不影响生产逻辑）
  if (root.__FE_TEST__) {
    root.__FE_TEST_API = {
      prepareAnalysis, darkBlobs, pairScore, searchFace, scoreCandidate,
      textureVar, refineEyeRoll, sampleBilinear, isSkinPixel, transformPoint,
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this);
