/**
 * 真实进度 UI 测试：服务端返回 phase/progress 时，前端进度大数字与阶段应同步，而不是时间估算。
 * 运行：node tests/ui/progress.cjs（需先 npm start，或用 run-all.cjs）
 */
const { resolvePlaywright, assert, newPage, openApp, mockAnalyze, mockGenerate, uploadProbe } = require('./helpers.cjs');

(async () => {
  const { chromium } = resolvePlaywright();
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await newPage(browser);

  await mockAnalyze(page, {
    analysisId: 'p1', source: 'fallback',
    recommendations: [{ name: '侧分纹理短发', reason: 'r', styling: 's', id: 'side-part-textured', prompt: 'p' }],
    avoid: [],
  });
  await mockGenerate(
    page,
    { taskId: 't1', status: 'queued', phase: 'queued', progress: 0, queuePosition: 1 },
    [
      { taskId: 't1', status: 'running', phase: 'request', progress: 35, queuePosition: null },
      { taskId: 't1', status: 'done', phase: 'done', progress: 100, imageUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', model: 'mock' },
    ]
  );

  await openApp(page);
  await uploadProbe(page);
  await page.waitForSelector('#scoreSection:not([hidden])', { timeout: 20000 });
  await page.locator('#recList .rec-card').first().click();

  // 第一次轮询返回 running/35（前端 data-phase 用状态名，服务端 phase 字段供文案）
  await page.waitForFunction(() => document.querySelector('#genPercentNum')?.textContent?.trim() === '35', null, { timeout: 20000 });
  const phase1 = await page.locator('#genStage').getAttribute('data-phase');
  assert(phase1 === 'running', `阶段应为 running，实际 ${phase1}`);
  console.log('✓ 真实进度同步：35% / running');

  // 第二次轮询返回 done/100
  await page.waitForFunction(() => document.querySelector('#genPercentNum')?.textContent?.trim() === '100', null, { timeout: 20000 });
  await page.waitForSelector('#genResultActions:not([hidden])', { timeout: 20000 });
  console.log('✓ 完成态：100% / done');

  assert(page.errors.length === 0, `不应有页面错误：${JSON.stringify(page.errors)}`);
  await browser.close();
  console.log('PROGRESS PASS');
})().catch((error) => {
  console.error('PROGRESS FAIL', error);
  process.exit(1);
});
