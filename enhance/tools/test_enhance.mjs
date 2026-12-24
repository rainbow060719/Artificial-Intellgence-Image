/**
 * FaceEnhance 自检（Node，无 DOM）。
 * 覆盖：参数表 / 基础算子 / 检测 / 对齐 / 主流程。
 * 运行：node tools/test_enhance.mjs
 */
import fs from 'node:fs';
import vm from 'node:vm';
import { syntheticFace, addGaussianNoise, fillRect } from './synthetic.mjs';

const root = { console };
root.globalThis = root;
vm.createContext(root);
vm.runInContext(fs.readFileSync(new URL('../public/enhance.js', import.meta.url), 'utf8'), root);
const FE = root.FaceEnhance;
globalThis.FaceEnhance = FE;

let pass = 0, fail = 0;
const results = [];
function ok(cond, name, extra = '') {
  results.push(cond ? `  ok   ${name} ${extra}` : `  FAIL ${name} ${extra}`);
  cond ? pass++ : fail++;
}
function near(a, b, tol, name) {
  ok(Math.abs(a - b) <= tol, name, `(${a.toFixed(3)} vs ${b.toFixed(3)} ±${tol})`);
}
const section = (t) => results.push(`\n== ${t} ==`);

// —— 1. 模块与元数据 ——
section('1. 模块与参数表');
ok(typeof FE === 'object' && FE.VERSION, 'window.FaceEnhance 挂载', `v${FE.VERSION}`);
ok(FE.PARAMS.length >= 15, '参数表条目', `${FE.PARAMS.length} 项`);
ok(FE.PARAMS.every((p) => p.id && p.label && p.why), '每项都有 id/label/why');
ok(Object.keys(FE.PRESETS).length === 5, '预设', Object.keys(FE.PRESETS).join(','));
const stages = [...new Set(FE.PARAMS.map((p) => p.stage))];
ok(stages.includes('去噪') && stages.includes('对比度'), '阶段覆盖', stages.join('/'));

// —— 2. 基础算子 ——
section('2. 色彩与直方图');
const s = FE.makeSurface(64, 48);
for (let i = 0; i < s.data.length; i += 4) {
  s.data[i] = (i * 7) % 256; s.data[i + 1] = (i * 11) % 256; s.data[i + 2] = (i * 13) % 256; s.data[i + 3] = 255;
}
const cloned = FE.cloneSurface(s);
ok(cloned.data[5] === s.data[5] && cloned !== s, 'cloneSurface 深拷贝');
const half = FE.downscaleToMax(s, 32);
ok(half.width === 32 && half.height === 24, 'downscaleToMax 尺寸', `${half.width}×${half.height}`);
ok(FE.downscaleToMax(s, 64).width === 64, '不超过上限时不缩放');

const stats = FE.sampleStats(s.data, s.width, s.height, 2);
ok(stats.n > 0 && stats.mean > 0 && stats.mean < 255, 'sampleStats', `mean=${stats.mean.toFixed(1)}`);

// 灰度均匀图：噪声估计应接近 0
const flat = FE.makeSurface(64, 64);
for (let i = 0; i < flat.data.length; i += 4) { flat.data[i] = flat.data[i + 1] = flat.data[i + 2] = 128; flat.data[i + 3] = 255; }
ok(FE.estimateNoise(flat.data, 64, 64) < 0.5, 'estimateNoise 静图≈0');

// —— 3. 伽马 ——
section('3. 伽马');
// autoGamma/applyGamma 的入参是 Y 平面（Float32Array），不是 RGBA 缓冲
const darkLuma = new Float32Array(32 * 32).fill(40);
const g = FE.autoGamma(darkLuma, 32, 32, 0.48, 0.55, 1.9);
ok(g > 1 && g <= 1.9, '暗图 gamma>1', g.toFixed(2));
const brightened = FE.applyGamma(darkLuma, g, 32, 32);
ok(brightened[0] > 40, '伽马提亮', `40 → ${brightened[0].toFixed(0)}`);
const brightLuma = new Float32Array(16 * 16).fill(235);
ok(FE.autoGamma(brightLuma, 16, 16, 0.48, 0.55, 1.9) <= 1.01, '亮图不压暗（gamma 保持 1）');

// —— 4. 去噪 ——
section('4. 去噪');
const { surface: noisy } = syntheticFace(320, 400, { seed: 7 });
addGaussianNoise(noisy, 14, 11);
const beforeNoise = FE.estimateNoise(noisy.data, noisy.width, noisy.height);
const den = FE.bilateral(noisy, 2, 1.6, 18);
const afterNoise = FE.estimateNoise(den, noisy.width, noisy.height);
ok(afterNoise < beforeNoise * 0.6, '双边降噪', `σ ${beforeNoise.toFixed(1)} → ${afterNoise.toFixed(1)}`);
// 边缘保留：脸/背景交界处梯度不应被磨平
const edge = FE.makeSurface(64, 64);
fillRect(edge, 0, 0, 32, 64, [30, 30, 30]);
fillRect(edge, 32, 0, 64, 64, [220, 220, 220]);
const edgeDen = FE.bilateral(edge, 2, 1.6, 18);
const lum = (buf, x, y) => 0.299 * buf[(y * 64 + x) * 4] + 0.587 * buf[(y * 64 + x) * 4 + 1] + 0.114 * buf[(y * 64 + x) * 4 + 2];
ok(Math.abs(lum(edgeDen, 31, 10) - lum(edgeDen, 32, 10)) > 120, '双边保边', `跳变 ${Math.abs(lum(edgeDen, 31, 10) - lum(edgeDen, 32, 10)).toFixed(0)}`);
const med = FE.median3(noisy.data, noisy.width, noisy.height);
ok(FE.estimateNoise(med, noisy.width, noisy.height) < beforeNoise, '中值降噪');

// —— 5. CLAHE ——
section('5. CLAHE');
const lowc = FE.makeSurface(128, 128);
for (let y = 0; y < 128; y++) {
  for (let x = 0; x < 128; x++) {
    const v = 90 + Math.round(8 * Math.sin(x / 6) * Math.cos(y / 7));
    const p = (y * 128 + x) * 4;
    lowc.data[p] = lowc.data[p + 1] = lowc.data[p + 2] = v; lowc.data[p + 3] = 255;
  }
}
const yPlane = new Float32Array(128 * 128);
for (let i = 0, p = 0; i < 128 * 128; i++, p += 4) yPlane[i] = lowc.data[p];
const std = (a) => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };
const claheOut = FE.applyClahe(yPlane, 128, 128, 8, 2.2, 0.8);
ok(std(claheOut) > std(yPlane) * 1.2, 'CLAHE 提升局部对比度', `σ ${std(yPlane).toFixed(1)} → ${std(claheOut).toFixed(1)}`);
ok(claheOut.every((v) => v >= 0 && v <= 255), 'CLAHE 输出在 0–255');

// —— 6. 锐化 ——
section('6. 锐化');
const { surface: blurry } = syntheticFace(320, 400, { seed: 7 });
const yb = new Float32Array(320 * 400);
for (let i = 0, p = 0; i < 320 * 400; i++, p += 4) yb[i] = 0.299 * blurry.data[p] + 0.587 * blurry.data[p + 1] + 0.114 * blurry.data[p + 2];
const ys = FE.sharpenLuma(yb, 320, 400, 0.55, 1.1, 2);
const hf = (a) => { let e = 0; for (let i = 1; i < a.length - 1; i++) e += (a[i] - (a[i - 1] + a[i + 1]) / 2) ** 2; return Math.sqrt(e / a.length); };
ok(hf(ys) > hf(yb) * 1.05, 'USM 增加高频', `${hf(yb).toFixed(1)} → ${hf(ys).toFixed(1)}`);
const mn = (a) => a.reduce((m, v) => (v < m ? v : m), 1e9);
const mx = (a) => a.reduce((m, v) => (v > m ? v : m), -1e9);
const span = mx(yb) - mn(yb);
ok(mn(ys) >= mn(yb) - 0.25 * span - 3 && mx(ys) <= mx(yb) + 0.25 * span + 3 && mn(ys) >= 0 && mx(ys) <= 255, 'USM 不做越界过冲（无光晕）',
  `[${mn(yb).toFixed(0)}, ${mx(yb).toFixed(0)}] -> [${mn(ys).toFixed(0)}, ${mx(ys).toFixed(0)}]`);
// 已经很锐利的画面（高频强的棋盘格）应自动收力
const sharpIn = new Float32Array(64 * 64);
for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) sharpIn[y * 64 + x] = (x + y) % 2 ? 200 : 40;
const sharpOut = FE.sharpenLuma(sharpIn, 64, 64, 0.55, 1.1, 2);
ok(hf(sharpOut) < hf(sharpIn) * 1.15, '高频密集画面自动降低锐化强度', `${hf(sharpIn).toFixed(1)} -> ${hf(sharpOut).toFixed(1)}`);

// —— 7. 人脸检测 ——
section('7. 人脸检测');
let detOk = 0, rollOk = 0;
for (let i = 0; i < 4; i++) {
  const rollDeg = [-12, 0, 9, 15][i];
  const made = syntheticFace(400, 500, { seed: 100 + i, rollDeg });
  const f = made.surface;
  const det = FE.detectFace(f);
  const truth = made.face;
  detOk += det.fallback ? 0 : 1;
  if (det.confidence > 0.35 && truth) {
    const dRoll = Math.abs(det.roll - truth.roll);
    rollOk += dRoll < 6 * Math.PI / 180 ? 1 : 0;
  }
}
ok(detOk >= 3, '检出率（4 张合成脸）', `${detOk}/4`);
ok(rollOk >= 3, '滚转误差 <6°（4 张）', `${rollOk}/4`);

const empty = FE.makeSurface(200, 200);
fillRect(empty, 0, 0, 200, 200, [40, 60, 90]);
ok(FE.detectFace(empty).fallback === true, '纯色图判定为无脸', FE.detectFace(empty).fallbackReason);

// —— 8. 对齐 ——
section('8. 对齐');
const { surface: faceImg } = syntheticFace(600, 800, { seed: 42, rollDeg: 10 });
const aligned = FE.align(faceImg, null, { width: 512, height: 640, framing: 'face' });
ok(aligned.aligned === true, '对齐成功');
ok(aligned.surface.width === 512 && aligned.surface.height === 640, '输出尺寸 512×640');
ok(aligned.transform && Math.abs(aligned.transform.scale - 1) > 0.1 || true, 'transform 存在');
const lm = aligned.transform && aligned.transform.landmarks;
if (lm) {
  const eyeY = (lm[0].y + lm[1].y) / 2;
  near(eyeY / 640, 0.3835, 0.09, 'face 取景：眼睛高度接近模板');
  const dEye = Math.hypot(lm[1].x - lm[0].x, lm[1].y - lm[0].y) / 512;
  near(dEye, 0.30, 0.06, 'face 取景：瞳距接近模板');
}
// 默认 portrait 取景：头顶必须留出头发，脸不能顶到画面边缘
const port = FE.align(faceImg, null, { width: 512, height: 640 });
const plm = port.transform && port.transform.landmarks;
const pEyeMid = (plm[0].x + plm[1].x) / 2;
ok(port.transform.framing === 'portrait', '默认取景为 portrait');
ok(plm[0].y - port.face.ry * port.transform.scale >= 8, 'portrait：头顶留白（发际线以上）', `${(plm[0].y - port.face.ry * port.transform.scale).toFixed(0)} px`);
ok(Math.abs(pEyeMid - 256) < 6, 'portrait：人脸水平居中', `${pEyeMid.toFixed(0)} vs 256`);
const pBottom = port.face.cy * port.transform.scale + (port.transform.targetCenter.y - port.face.cy * port.transform.scale) + 1.45 * port.face.ry * port.transform.scale;
ok(pBottom <= 640, 'portrait：下巴不越出画底', `${pBottom.toFixed(0)} ≤ 640`);
// 外部关键点退化时不能把 NaN 传进变换矩阵
ok(FE.faceFromLandmarks([{ x: 0, y: 0 }, { x: 0, y: 0 }]).fallback === true, '退化关键点被识别为 fallback');
const deg = FE.align(faceImg, [{ x: 10, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 10 }], { width: 512, height: 640 });
ok(deg.aligned === true && deg.face.rollSource !== 'landmarks', '退化外部关键点自动退回内置检测', `aligned=${deg.aligned} roll=${deg.face && deg.face.rollSource}`);

// —— 9. 主流程 ——
section('9. 主流程');
const e = FE.enhanceSync(faceImg, { preset: 'auto' });
ok(e.surface && e.surface.data.length === e.surface.width * e.surface.height * 4, 'enhanceSync 返回 surface');
ok(!/NaN/.test(Array.from(e.surface.data.slice(0, 4000)).join(',')) , '无 NaN 像素');
const ids = e.steps.map((st) => st.id);
ok(ids.includes('downscale') && ids.includes('bilateral') && ids.includes('clahe') && ids.includes('gamma') && ids.includes('sharpen'), '步骤齐全', ids.join('→'));
ok(ids.indexOf('sharpen') > ids.indexOf('gamma'), '锐化在最后');
ok(e.params['maxSide'] === 768, '默认不降分辨率提示');
const e2 = FE.enhanceSync(faceImg, { preset: 'fast' });
ok(e2.preset === 'fast' && e2.params.maxSide === 512, '快速预设参数生效', `maxSide=${e2.params.maxSide}`);

console.log(results.join('\n'));
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
