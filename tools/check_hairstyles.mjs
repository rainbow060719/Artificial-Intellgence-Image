/**
 * 发型库校验：npm run check:hairstyles
 *
 * 检查：
 *   1. 字段完整：id/name/gender/suit/avoid/desc/styling/prompt 全部存在且合法
 *   2. id 唯一；suit/avoid 的 key 必须是 shared/faceShape.js 的 FACE_TYPES
 *   3. suit 与 avoid 不得重叠
 *   4. 覆盖率：每类脸型 × 每个性别（male/female，unisex 两边都算）suit 覆盖 ≥ 3 款
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { FACE_TYPES } = await import(pathToFileURL(join(root, 'shared/faceShape.js')).href);
const TYPE_KEYS = Object.keys(FACE_TYPES);
const styles = JSON.parse(readFileSync(join(root, 'data/hairstyles.json'), 'utf8'));

const errors = [];
const warn = (id, msg) => errors.push(`[${id}] ${msg}`);

const ids = new Set();
for (const s of styles) {
  if (!s.id || typeof s.id !== 'string') { warn(s.id || '(缺 id)', 'id 缺失或非法'); continue; }
  if (ids.has(s.id)) warn(s.id, 'id 重复');
  ids.add(s.id);

  for (const key of ['name', 'desc', 'styling', 'prompt']) {
    if (!s[key] || typeof s[key] !== 'string' || !s[key].trim()) warn(s.id, `字段 ${key} 缺失或为空`);
  }
  if (!['male', 'female', 'unisex'].includes(s.gender)) warn(s.id, `gender 非法：${s.gender}`);

  if (!Array.isArray(s.suit) || s.suit.length === 0) warn(s.id, 'suit 缺失或为空数组');
  if (!Array.isArray(s.avoid)) warn(s.id, 'avoid 缺失或不是数组');
  for (const [arr, required] of [['suit', true], ['avoid', false]]) {
    if (required && (!Array.isArray(s[arr]) || s[arr].length === 0)) continue; // 上面已报
    if (!Array.isArray(s[arr])) continue;
    for (const t of s[arr]) {
      if (!TYPE_KEYS.includes(t)) warn(s.id, `${arr} 含未知脸型 key：${t}`);
    }
  }
  const overlap = (s.suit || []).filter((t) => (s.avoid || []).includes(t));
  if (overlap.length) warn(s.id, `suit 与 avoid 重叠：${overlap.join(',')}`);
}

// 覆盖率：每脸型 × 每性别 ≥ 3
const MIN_COVER = 3;
const coverage = [];
for (const type of TYPE_KEYS) {
  for (const gender of ['male', 'female']) {
    const hits = styles.filter(
      (s) => (s.gender === gender || s.gender === 'unisex') && (s.suit || []).includes(type)
    );
    if (hits.length < MIN_COVER) {
      errors.push(`覆盖不足：${gender} × ${type} 仅 ${hits.length} 款（要求 ≥ ${MIN_COVER}）`);
    }
    coverage.push(`${gender}/${type}: ${hits.length}`);
  }
}

const genderCount = styles.reduce((acc, s) => { acc[s.gender] = (acc[s.gender] || 0) + 1; return acc; }, {});
console.log(`发型库共 ${styles.length} 款`, JSON.stringify(genderCount));
console.log(coverage.join('  '));

if (errors.length) {
  console.error(`\n✗ ${errors.length} 个问题：`);
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log('✓ 发型库校验通过');
