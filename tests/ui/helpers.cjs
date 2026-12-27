/**
 * UI 测试共享工具（Playwright + Edge）。
 *
 * Playwright 解析顺序：
 *   1. 项目本地依赖里的 playwright（npm i -D playwright 后自动生效）
 *   2. npx 缓存里的 playwright（先运行过一次 `npx playwright --version` 即可）
 *
 * 约定：所有 UI 测试通过 FACEFIT_BASE_URL 指向被测服务（默认 http://localhost:5173），
 *       由 run-all.cjs 统一起停服务。
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const BASE_URL = process.env.FACEFIT_BASE_URL || 'http://localhost:5173';
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'probe-face.jpg');

function resolvePlaywright() {
  try {
    return require('playwright');
  } catch {
    /* fall through to npx cache */
  }
  const bases = [];
  if (process.env.LOCALAPPDATA) bases.push(path.join(process.env.LOCALAPPDATA, 'npm-cache', '_npx'));
  if (process.platform === 'win32') bases.push(path.join(os.homedir(), 'AppData', 'Local', 'npm-cache', '_npx'));
  bases.push(path.join(os.homedir(), '.npm', '_npx'));
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    for (const entry of fs.readdirSync(base)) {
      const pw = path.join(base, entry, 'node_modules', 'playwright');
      if (fs.existsSync(pw)) return require(pw);
    }
  }
  throw new Error('找不到 playwright：先运行 npx playwright --version，或 npm i -D playwright');
}

function assert(cond, msg) {
  if (!cond) throw new Error(`断言失败：${msg}`);
}

/** 打开页面并收集 pageerror；离线化分割模型下载。 */
async function newPage(browser, { width = 1440, height = 1000 } = {}) {
  const page = await browser.newPage({ viewport: { width, height } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  await page.route('**/storage.googleapis.com/**', (route) => route.abort());
  return page;
}

async function openApp(page) {
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => document.querySelector('#modelStatusText')?.textContent?.includes('已就绪'),
    null,
    { timeout: 45000 }
  );
}

/** mock /api/analyze；captureBody 可拿到请求体。 */
async function mockAnalyze(page, payload, captureBody) {
  await page.route('**/api/analyze', async (route) => {
    if (captureBody) captureBody(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
  });
}

/** mock /api/generate：POST 返回 postBody，轮询依次返回 pollBodies。 */
async function mockGenerate(page, postBody, pollBodies) {
  let polls = 0;
  await page.route('**/api/generate**', (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify(postBody) });
    }
    const body = pollBodies[Math.min(polls, pollBodies.length - 1)];
    polls += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

async function uploadProbe(page) {
  await page.setInputFiles('#fileInput', FIXTURE);
}

module.exports = {
  resolvePlaywright,
  assert,
  newPage,
  openApp,
  mockAnalyze,
  mockGenerate,
  uploadProbe,
  BASE_URL,
  FIXTURE,
};
