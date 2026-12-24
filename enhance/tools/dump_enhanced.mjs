// 为真人照实验导出"仅光度增强"（不裁剪、不对齐）的原始像素，交给 MediaPipe 复检关键点。
// 用法：node tools/dump_enhanced.mjs   （读 testset_photo/cases.json，写 testset_photo/enh/*.rgba.z）
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const SET = process.env.EVAL_SET || 'testset_photo';

const sandbox = { console, Math, Date, performance: { now: () => Date.now() }, Uint8Array, Uint8ClampedArray, Float64Array, Int32Array, Float32Array };
sandbox.self = sandbox; sandbox.window = sandbox; sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', 'enhance.js'), 'utf8'), sandbox, { filename: 'enhance.js' });
const FE = sandbox.FaceEnhance;

const cases = JSON.parse(fs.readFileSync(path.join(ROOT, SET, 'cases.json'), 'utf8')).cases;
const outDir = path.join(ROOT, SET, 'enh');
fs.mkdirSync(outDir, { recursive: true });

const rows = [];
for (const c of cases) {
  const z = fs.readFileSync(path.join(ROOT, SET, 'raw', c.id + '.rgba.z'));
  const rgba = new Uint8Array(zlib.inflateSync(z));
  const surface = { width: c.width, height: c.height, data: rgba };
  const res = FE.enhanceSync(surface, { preset: 'auto', align: false });
  const out = res.surface;
  const px = new Uint8Array(out.width * out.height * 4);
  for (let i = 0, j = 0, n = out.width * out.height * 4; i < n; i += 4, j += 4) {
    px[j] = out.data[i]; px[j + 1] = out.data[i + 1]; px[j + 2] = out.data[i + 2]; px[j + 3] = 255;
  }
  fs.writeFileSync(path.join(outDir, c.id + '.rgba.z'), zlib.gzipSync(Buffer.from(px), { level: 6 }));
  rows.push({ id: c.id, width: out.width, height: out.height, srcW: c.width, srcH: c.height, gamma: +res.stats.gamma.toFixed(3), sigma: +res.stats.sigmaN.toFixed(2), ms: Math.round(res.steps.reduce((a, s) => a + (s.ms || 0), 0)) });
  console.log(`${c.id} ${c.width}x${c.height}->${out.width}x${out.height} gamma=${res.stats.gamma.toFixed(2)} sigma=${res.stats.sigmaN.toFixed(1)} ${rows.at(-1).ms}ms`);
}
fs.writeFileSync(path.join(ROOT, 'results', `enh_meta_${SET}.json`), JSON.stringify(rows, null, 2));
console.log(`\n导出 ${rows.length} 张增强图 -> ${SET}/enh`);
