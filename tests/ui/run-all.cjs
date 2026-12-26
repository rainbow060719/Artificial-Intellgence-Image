/**
 * UI 测试统一入口：起临时服务 → 依次跑 4 个测试 → 关服务。
 * 运行：node tests/ui/run-all.cjs（需要 npx playwright 或本地安装 playwright）
 */
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const http = require('node:http');

const PORT = process.env.FACEFIT_TEST_PORT || '5199';
const BASE = `http://localhost:${PORT}`;
const ROOT = path.join(__dirname, '..', '..');
const TESTS = ['full-flow.cjs', 'gender.cjs', 'progress.cjs', 'history.cjs'];

function waitForHealth(attempt = 0) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${BASE}/api/health`, (res) => {
      res.resume();
      if (res.statusCode === 200) return resolve();
      retry();
    });
    req.on('error', retry);
    function retry() {
      if (attempt > 60) return reject(new Error('服务 30 秒内未就绪'));
      setTimeout(() => waitForHealth(attempt + 1).then(resolve, reject), 500);
    }
  });
}

function runTest(file) {
  return new Promise((resolve) => {
    console.log(`\n===== ${file} =====`);
    const child = spawn(process.execPath, [path.join(__dirname, file)], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, FACEFIT_BASE_URL: BASE },
    });
    child.on('exit', (code) => resolve(code === 0 ? 0 : 1));
  });
}

(async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'facefit-ui-test-'));
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    stdio: 'ignore',
    env: { ...process.env, PORT, FACE_FIT_DATA_DIR: dataDir },
  });

  let failed = 0;
  try {
    await waitForHealth();
    console.log(`测试服务已就绪：${BASE}（隔离数据目录，不碰真实数据库）`);
    for (const test of TESTS) failed += await runTest(test);
  } finally {
    server.kill();
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows 句柄延迟，忽略 */ }
  }

  if (failed) {
    console.error(`\n✗ ${failed} 个 UI 测试失败`);
    process.exit(1);
  }
  console.log('\n✓ 全部 UI 测试通过');
})().catch((error) => {
  console.error('RUN-ALL FAIL', error);
  process.exit(1);
});
