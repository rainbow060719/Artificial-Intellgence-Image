/**
 * 从 enhance.js 的 PARAMS/PRESETS 元数据生成报告用的参数表。
 * 输出：docs/PARAMS.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FE = require('../public/enhance.js');
const ROOT = path.resolve(import.meta.dirname, '..');
const docs = path.join(ROOT, 'docs');
fs.mkdirSync(docs, { recursive: true });

const val = (v) => (Array.isArray(v) ? `[${v.join(', ')}]` : String(v));
const lines = [];
lines.push('# 算子参数与选择理由\n');
lines.push('> 本表由 `tools/gen_params.mjs` 从 `public/enhance.js` 的 `PARAMS` 元数据生成，与代码严格同步。\n');
lines.push('| 阶段 | 参数 | 默认值 | 单位 | 可选范围 | 选择理由 |');
lines.push('|---|---|---|---|---|---|');
for (const p of FE.PARAMS) {
  lines.push(`| ${p.stage} | ${p.label} \`${p.id}\` | ${val(p.default)} | ${p.unit || '—'} | ${p.range || '—'} | ${p.why} |`);
}
lines.push('\n## 预设\n');
lines.push('| 预设 | 说明 | 覆盖参数 |');
lines.push('|---|---|---|');
for (const [k, v] of Object.entries(FE.PRESETS)) {
  const ov = v.overrides ? Object.entries(v.overrides).map(([kk, vv]) => `\`${kk}\`=${val(vv)}`).join('<br>') : '—';
  lines.push(`| \`${k}\` ${v.label} | ${v.why} | ${ov} |`);
}
fs.writeFileSync(path.join(docs, 'PARAMS.md'), lines.join('\n'));
console.log(`已写入 docs/PARAMS.md：${FE.PARAMS.length} 个参数，${Object.keys(FE.PRESETS).length} 个预设`);
