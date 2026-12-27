/**
 * UI 测试统一入口：起临时服务 → 逐个运行用例 → 关服务。
 * 运行：node tests/ui/run-all.cjs（需要 npx playwright 或本地安装 playwright）
 */
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');

const PORT = process.env.FACEFIT_TEST_PORT || '0';
const ROOT = path.join(__dirname, '..', '..');
const TESTS = ['full-flow.cjs', 'gender.cjs', 'progress.cjs', 'history.cjs', 'desktop.cjs', 'access.cjs'];

// 只使用当前测试进程成功绑定的地址，避免误连开发中的真实服务。
async function waitForServer(server) {
  const lines = createInterface({ input: server.stdout });
  const timer = setTimeout(() => lines.close(), 30000);
  try {
    for await (const line of lines) {
      const match = line.match(/http:\/\/localhost:\d+/);
      if (match) return match[0];
    }
    throw new Error('测试服务启动失败，请检查测试端口与配置。');
  } finally {
    clearTimeout(timer);
    lines.close();
  }
}

function runTest(file, base) {
  return new Promise((resolve) => {
    console.log(`\n===== ${file} =====`);
    const child = spawn(process.execPath, [path.join(__dirname, file)], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, FACEFIT_BASE_URL: base },
    });
    child.on('exit', (code) => resolve(code === 0 ? 0 : 1));
  });
}

(async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'facefit-ui-test-'));
  const server = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env, PORT, FACE_FIT_DATA_DIR: dataDir, FACE_FIT_UPLOAD_DIR: path.join(dataDir, 'uploads'),
      SF_API_KEY: 'mock-only', SF_API_BASE: 'http://127.0.0.1:1/v1', ACCESS_CODE: '', MAX_RETRY: '0',
    },
  });

  let failed = 0;
  try {
    const base = await waitForServer(server);
    console.log(`测试服务已就绪：${base}（隔离数据目录，不碰真实数据库）`);
    for (const test of TESTS) failed += await runTest(test, base);
  } finally {
    if (server.exitCode === null) {
      const stopped = new Promise((resolve) => server.once('exit', resolve));
      server.kill();
      await stopped;
    }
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
