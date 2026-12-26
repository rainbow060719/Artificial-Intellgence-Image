/**
 * 历史记录 UI 测试：弹窗打开、列表渲染（mock 数据）、tab 切换、详情/返回。
 * 运行：node tests/ui/history.cjs（需先 npm start，或用 run-all.cjs）
 */
const { resolvePlaywright, assert, newPage, openApp, mockAnalyze } = require('./helpers.cjs');

const NOW = Date.now();
const ANALYSES = [
  { id: 'a1', createdAtMs: NOW - 1000, faceType: 'round', faceTypeName: '圆脸', confidence: 0.93, totalScore: 95, recommendSrc: 'llm' },
  { id: 'a2', createdAtMs: NOW - 60000, faceType: 'heart', faceTypeName: '心形脸', confidence: 0.9, totalScore: 96, recommendSrc: 'fallback' },
];
const GENERATIONS = [
  { id: 'g1', createdAtMs: NOW - 2000, hairstyleName: '侧分纹理短发', status: 'done', model: 'Qwen-Image-Edit-2509' },
];

function historyPayload(kind) {
  const payload = { kind, filters: {}, pagination: { limit: 50, offset: 0 } };
  if (kind === 'all' || kind === 'analyses') {
    payload.analyses = ANALYSES;
    payload.pagination.analyses = { total: ANALYSES.length, returned: ANALYSES.length, hasMore: false };
  }
  if (kind === 'all' || kind === 'generations') {
    payload.generations = GENERATIONS;
    payload.pagination.generations = { total: GENERATIONS.length, returned: GENERATIONS.length, hasMore: false };
  }
  return payload;
}

(async () => {
  const { chromium } = resolvePlaywright();
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await newPage(browser);

  await mockAnalyze(page, { analysisId: 'mock-test', source: 'fallback', recommendations: [], avoid: [] });
  await page.route('**/api/history**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.includes('/api/history/') && route.request().method() === 'GET') {
      // 详情
      const isGeneration = url.searchParams.get('kind') === 'generations';
      const item = isGeneration
        ? GENERATIONS[0]
        : { ...ANALYSES[0], metrics: {}, shape: {}, score: { total: 95 }, recommendation: {} };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ item }) });
    }
    const kind = url.searchParams.get('kind') || 'all';
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(historyPayload(kind)) });
  });

  await openApp(page);

  // 打开历史弹窗
  await page.locator('#historyOpenBtn').click();
  await page.waitForSelector('#historyList .history-row', { timeout: 15000 });
  const rows = await page.locator('#historyList .history-row').count();
  assert(rows === 3, `历史列表应为 3 行，实际 ${rows}`);
  const status = await page.locator('#historyStatus').innerText();
  assert(status.includes('3'), `状态文案应含记录数，实际：${status}`);
  console.log('✓ 历史弹窗渲染 3 行：', status);

  // 点击首行进详情再返回
  await page.locator('#historyList .history-row').first().click();
  await page.waitForSelector('#historyDetail:not([hidden])', { timeout: 10000 });
  const detailTitle = await page.locator('#historyDetailBody').innerText();
  assert(detailTitle.length > 0, '详情内容不应为空');
  console.log('✓ 历史详情渲染：', detailTitle.split('\n').filter(Boolean).slice(0, 2).join(' | '));
  await page.locator('#historyBackBtn').click();
  await page.waitForSelector('#historyList .history-row', { timeout: 10000 });

  // tab 切换到 generations
  await page.locator('.history-tab[data-history-kind="generations"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#historyList .history-row').length === 1, null, { timeout: 10000 });
  console.log('✓ tab 切换 generations → 1 行');

  await page.locator('#historyCloseBtn').click();
  assert(!(await page.locator('#historyDialog').evaluate((el) => el.hasAttribute('open'))), '关闭后弹窗应不再 open');

  assert(page.errors.length === 0, `不应有页面错误：${JSON.stringify(page.errors)}`);
  await browser.close();
  console.log('HISTORY PASS');
})().catch((error) => {
  console.error('HISTORY FAIL', error);
  process.exit(1);
});
