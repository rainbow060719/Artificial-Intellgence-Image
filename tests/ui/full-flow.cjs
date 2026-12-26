/**
 * 全流程 UI 测试：上传 → 评分 → 增强对比 → 分割掩膜 → 推荐 → 生成失败/兜底 → 重试成功 → 移动端 → 摄像头。
 * 运行：node tests/ui/full-flow.cjs（需先 npm start，或用 run-all.cjs）
 */
const fs = require('node:fs');
const { resolvePlaywright, assert, newPage, openApp, mockAnalyze, mockGenerate, uploadProbe, FIXTURE } = require('./helpers.cjs');

const b64 = fs.readFileSync(FIXTURE).toString('base64');
const RECS = [
  { name: '侧分纹理短发', reason: '测试理由', styling: '测试打理', id: 'side-part-textured', prompt: 'y' },
  { name: '八字刘海短发', reason: '测试理由 2', styling: '测试打理 2', id: 'curtain-bangs', prompt: 'z' },
  { name: '侧分层次中长发', reason: '测试理由 3', styling: '测试打理 3', id: 'long-layered-side', prompt: 'w' },
];

(async () => {
  const { chromium } = resolvePlaywright();
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await newPage(browser);

  await mockAnalyze(page, { analysisId: 'mock-test', source: 'fallback', description: '测试推荐', recommendations: RECS, avoid: [] });
  await mockGenerate(
    page,
    { taskId: 't1', status: 'queued', phase: 'queued', progress: 0, queuePosition: 1 },
    [
      { taskId: 't1', status: 'queued', phase: 'queued', progress: 0, queuePosition: 2 },
      { taskId: 't1', status: 'failed', phase: 'failed', progress: 100, error: '模拟：图像模型超时' },
      { taskId: 't1', status: 'done', phase: 'done', progress: 100, imageUrl: `data:image/jpeg;base64,${b64}`, model: 'mock' },
    ]
  );

  await openApp(page);
  await uploadProbe(page);
  await page.waitForSelector('#scoreSection:not([hidden])', { timeout: 20000 });
  const scoreText = await page.locator('#scoreSection').innerText();
  assert(/分/.test(scoreText), `评分区应显示分数，实际：${scoreText.slice(0, 80)}`);
  const enhanceSteps = await page.locator('#enhanceSteps').innerText();
  assert(enhanceSteps.includes('来源 landmarks'), `增强对齐应使用 MediaPipe 关键点，实际步骤：${enhanceSteps}`);
  console.log('✓ 上传后评分区渲染：', scoreText.split('\n').filter(Boolean).slice(0, 4).join(' | '));

  await page.locator('.view-tab[data-view="compare"]').click();
  assert(!(await page.locator('.view-tab[data-view="compare"]').isDisabled()), '增强对比 tab 不应禁用');
  assert((await page.locator('#compareRange').inputValue()) === '50', '对比滑杆默认应为 50');
  console.log('✓ 增强对比视图可用');

  await page.locator('.view-tab[data-view="mask"]').click();
  assert(!(await page.locator('.view-tab[data-view="mask"]').isDisabled()), '分割掩膜 tab 不应禁用');
  const maskSource = await page.locator('#maskSource').innerText();
  assert(maskSource.trim().length > 0, '掩膜来源标注不应为空');
  console.log('✓ 分割掩膜视图可用：', maskSource);

  const recCount = await page.locator('#recList .rec-card').count();
  assert(recCount === 3, `推荐应为 3 款，实际 ${recCount}`);
  console.log('✓ 推荐渲染 3 款');

  await page.locator('#recList .rec-card').first().click();
  await page.waitForSelector('#genError:not([hidden])', { timeout: 20000 });
  const failText = await page.locator('#genError').innerText();
  assert(/兜底|失败/.test(failText), `失败态应提示兜底或失败，实际：${failText.slice(0, 60)}`);
  console.log('✓ 生成失败态：', failText.split('\n').filter(Boolean).slice(0, 2).join(' | '));

  await page.locator('#retryBtn').click();
  await page.waitForSelector('#genResultActions:not([hidden])', { timeout: 20000 });
  const doneStatus = await page.locator('#genStatus').innerText();
  assert(/完成/.test(doneStatus), `重试后应完成，实际：${doneStatus}`);
  console.log('✓ 重试后生成完成：', doneStatus);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert(overflow <= 0, `移动端 390px 不应横向溢出，实际 ${overflow}px`);
  console.log('✓ 移动端 390px 无横向溢出');

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator('#cameraOpenBtn').click();
  await page.waitForTimeout(600);
  assert(await page.locator('#cameraDialog').evaluate((el) => el.hasAttribute('open')), '摄像头弹窗应打开');
  await page.locator('#cameraCloseBtn').click();
  console.log('✓ 摄像头弹窗开合正常');

  assert(page.errors.length === 0, `不应有页面错误：${JSON.stringify(page.errors)}`);
  console.log('✓ 无 pageerror');
  await browser.close();
  console.log('FULL-FLOW PASS');
})().catch((error) => {
  console.error('FULL-FLOW FAIL', error);
  process.exit(1);
});
