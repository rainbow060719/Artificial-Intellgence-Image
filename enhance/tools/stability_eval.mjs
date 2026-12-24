/**
 * 关键点稳定性实验：原图 vs 增强后（同一坐标系，仅光度增强，不含对齐）
 *
 * 为什么不含对齐：
 *   对齐会把画面旋转/放大约 2 倍，检测器在「放大后的巨脸」上工作属于另一个分布，
 *   用它评估「增强是否稳定了关键点」会把两种因素混在一起。对齐的正确性单独用
 *   「关键点是否落到标准位置」来验证（见 alignment 部分）。
 *
 * 指标：
 *   NME  = 5 点平均欧氏误差 / 双眼间距（越小越稳）
 *   roll = 眼线与水平线夹角误差（度）
 *   检出 = 置信度 ≥ 0.3 且非回退
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FE = require('../public/enhance.js');
const ROOT = path.resolve(import.meta.dirname, '..');
// EVAL_SET 可指向另一套数据集（如 testset_photo 真照片），默认 testset
const SET = process.env.EVAL_SET || 'testset';
const OUT = SET === 'testset' ? 'stability' : 'stability_' + SET.replace(/^testset_/, '');
const cases = JSON.parse(fs.readFileSync(path.join(ROOT, SET, 'cases.json'), 'utf8')).cases;

function loadSurface(c) {
  const buf = zlib.inflateSync(fs.readFileSync(path.join(ROOT, SET, 'raw', c.id + '.rgba.z')));
  const s = FE.makeSurface(c.width, c.height);
  s.data.set(buf);
  return s;
}

const lmOf = (face) => FE.landmarksFromFace(face).map((p) => [p.x, p.y]);

function nme(pred, gt) {
  const iod = Math.hypot(gt[1][0] - gt[0][0], gt[1][1] - gt[0][1]);
  let e = 0;
  for (let i = 0; i < 5; i++) e += Math.hypot(pred[i][0] - gt[i][0], pred[i][1] - gt[i][1]);
  return e / 5 / iod;
}

function circDiffDeg(a, b) {
  return Math.abs(((a - b + 180) % 360 + 360) % 360 - 180);
}

const rows = [];
const t0 = Date.now();

for (const c of cases) {
  const raw = loadSurface(c);
  const work = FE.downscaleToMax(raw, 768);
  const scale = work.width / raw.width;
  const gtWork = c.landmarks.map(([x, y]) => [x * scale, y * scale]);
  const gtTilt = Math.atan2(gtWork[1][1] - gtWork[0][1], gtWork[1][0] - gtWork[0][0]);

  // A：原图直接检测
  const fa = FE.detectFace(work);
  const A = nme(lmOf(fa), gtWork);

  // B：仅光度增强后检测（同尺寸、同坐标系）
  const ph = FE.enhanceSync(work, { preset: 'auto', align: false });
  const fb = FE.detectFace(ph.surface);
  const B = nme(lmOf(fb), gtWork);

  // 对齐正确性：把真值 5 点送进 align，看它是否落到标准位置。
  // 统计用 face 构图（ArcFace 标准：眼距 0.30、眼线 0.3835），生产默认是 portrait（保留头发），两者构图不同，
  // 这里只验证「旋转/缩放矩阵是否把关键点送到标准位置」，所以固定用 face 构图，数值才可比。
  const full = FE.enhanceSync(work, { preset: 'auto', overrides: { 'align.framing': 'face' } });
  let align = null;
  if (full.aligned) {
    const T = full.aligned.transform;
    const gtOut = gtWork.map(([x, y]) => {
      const [a, b, cc, d, e, f] = T.matrix;
      return [a * x + b * y + cc, d * x + e * y + f];
    });
    const [le, re] = gtOut;
    const [W, H] = [full.surface.width, full.surface.height];
    align = {
      rollOut: +(((Math.atan2(re[1] - le[1], re[0] - le[0]) * 180) / Math.PI).toFixed(2)),
      iodOut: +(Math.hypot(re[0] - le[0], re[1] - le[1]) / W).toFixed(3),
      eyeYOut: +(((le[1] + re[1]) / 2) / H).toFixed(3),
      cxOut: +(((le[0] + re[0]) / 2) / W).toFixed(3),
      scale: +T.scale.toFixed(2),
    };
  }

  const detectedA = !fa.fallback && fa.confidence >= 0.3;
  const detectedB = !fb.fallback && fb.confidence >= 0.3;
  rows.push({
    id: c.id, category: c.category, size: `${c.width}x${c.height}`,
    detectedA, detectedB,
    confA: +fa.confidence.toFixed(3), confB: +fb.confidence.toFixed(3),
    nmeA: +A.toFixed(4), nmeB: +B.toFixed(4),
    rollErrA: fa.fallback ? null : +circDiffDeg((fa.roll * 180) / Math.PI, (gtTilt * 180) / Math.PI).toFixed(2),
    rollErrB: fb.fallback ? null : +circDiffDeg((fb.roll * 180) / Math.PI, (gtTilt * 180) / Math.PI).toFixed(2),
    alignRoll: align ? align.rollOut : null,
    alignIod: align ? align.iodOut : null,
    gamma: +full.stats.gamma.toFixed(3),
    noiseSigma: +full.stats.sigmaN.toFixed(2),
    blurSigma: +c.blur_sigma,
    aligned: !!full.aligned,
    ms: Math.round(full.steps.reduce((a, st) => a + (st.ms || 0), 0)),
  });
  const r = rows.at(-1);
  console.log(`${c.id} ${c.category.padEnd(8)} NME A=${A.toFixed(3)} B=${B.toFixed(3)} rollErr A=${r.rollErrA} B=${r.rollErrB} alignRoll=${r.alignRoll} iod=${r.alignIod}`);
}

function stats(key, filter = () => true) {
  const v = rows.filter(filter).map((r) => r[key]).filter((x) => x != null && Number.isFinite(x));
  if (!v.length) return { n: 0, mean: null, sd: null, median: null };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
  const sorted = [...v].sort((a, b) => a - b);
  return { n: v.length, mean: +mean.toFixed(4), sd: +sd.toFixed(4), median: +sorted[(v.length - 1) >> 1].toFixed(4) };
}

const summary = {
  dataset: SET,
  generatedAt: new Date().toISOString(),
  protocol: {
    dataset: 'testset/cases.json（20 张合成人脸，含真值 5 点）',
    variants: ['A=原图', 'B=光度增强（去噪+白平衡+CLAHE+Gamma+锐化，不含对齐）'],
    nme: '5 点平均欧氏误差 / 双眼间距（归一化，越小越稳）',
    alignCheck: '真值 5 点经对齐矩阵后的眼线角度、眼距/画宽、眼高/画高、眼心 x/画宽',
  },
  detection: {
    rateA: +(rows.filter((r) => r.detectedA).length / rows.length).toFixed(3),
    rateB: +(rows.filter((r) => r.detectedB).length / rows.length).toFixed(3),
  },
  overall: {
    nmeA: stats('nmeA'), nmeB: stats('nmeB'),
    rollErrA: stats('rollErrA'), rollErrB: stats('rollErrB'),
    alignRoll: stats('alignRoll'), alignIod: stats('alignIod'),
  },
  byCategory: {},
  elapsedMs: Date.now() - t0,
};

for (const cat of [...new Set(rows.map((r) => r.category))]) {
  const f = (r) => r.category === cat;
  summary.byCategory[cat] = {
    n: rows.filter(f).length,
    nmeA: stats('nmeA', f), nmeB: stats('nmeB', f),
    detA: +(rows.filter((r) => f(r) && r.detectedA).length / rows.filter(f).length).toFixed(2),
    detB: +(rows.filter((r) => f(r) && r.detectedB).length / rows.filter(f).length).toFixed(2),
  };
}

fs.mkdirSync(path.join(ROOT, 'results'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'results', OUT + '.json'), JSON.stringify({ summary, rows }, null, 2));

const header = ['id', 'category', 'size', 'detectedA', 'detectedB', 'confA', 'confB', 'nmeA', 'nmeB', 'rollErrA', 'rollErrB', 'alignRoll', 'alignIod', 'gamma', 'noiseSigma', 'blurSigma', 'aligned', 'ms'];
fs.writeFileSync(path.join(ROOT, 'results', OUT + '.csv'),
  [header.join(','), ...rows.map((r) => header.map((h) => r[h]).join(','))].join('\n'));

const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const md = [];
md.push('# 关键点稳定性实验（20 张合成人脸）\n');
md.push(`生成时间：${summary.generatedAt}　耗时：${(summary.elapsedMs / 1000).toFixed(1)} s\n`);
md.push('## 总体（NME 越小越稳，归一化到双眼间距）\n');
md.push('| 方案 | NME 均值 | 标准差 | 中位数 |\n|---|---|---|---|');
md.push(`| A 原图 | ${pct(summary.overall.nmeA.mean)} | ${pct(summary.overall.nmeA.sd)} | ${pct(summary.overall.nmeA.median)} |`);
md.push(`| B 增强后 | ${pct(summary.overall.nmeB.mean)} | ${pct(summary.overall.nmeB.sd)} | ${pct(summary.overall.nmeB.median)} |`);
md.push('');
md.push(`检出率：A ${(summary.detection.rateA * 100).toFixed(0)}% → B ${(summary.detection.rateB * 100).toFixed(0)}%　`
  + `roll 误差：A ${summary.overall.rollErrA.mean}° → B ${summary.overall.rollErrB.mean}°\n`);
md.push('## 对齐正确性（真值关键点经对齐矩阵后应落在标准位置）\n');
md.push(`眼线残留角度 ${summary.overall.alignRoll.mean}°（目标 0°）　眼距/画宽 ${summary.overall.alignIod.mean}（目标 0.30）\n`);
md.push('## 分组\n');
md.push('| 分组 | n | NME A | NME B | 检出 A | 检出 B |\n|---|---|---|---|---|---|');
for (const [cat, v] of Object.entries(summary.byCategory)) {
  md.push(`| ${cat} | ${v.n} | ${pct(v.nmeA.mean)} | ${pct(v.nmeB.mean)} | ${v.detA * 100}% | ${v.detB * 100}% |`);
}
md.push('\n## 逐图\n');
md.push('| 图 | 分组 | NME A | NME B | rollErr A | rollErr B | 伽马 | σ 噪声 | 对齐 |\n|---|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  md.push(`| ${r.id} | ${r.category} | ${pct(r.nmeA)} | ${pct(r.nmeB)} | ${r.rollErrA ?? '—'} | ${r.rollErrB ?? '—'} | ${r.gamma} | ${r.noiseSigma} | ${r.aligned ? '是' : '否'} |`);
}
fs.writeFileSync(path.join(ROOT, 'results', OUT + '.md'), md.join('\n'));

console.log('\n' + md.slice(0, 16).join('\n'));
console.log(`\n结果已写入 results/${OUT}.{json,csv,md}，总耗时 ${(summary.elapsedMs / 1000).toFixed(1)}s`);
