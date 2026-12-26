/**
 * 性别选择器 UI 测试：选择 男/女/不指定 后，/api/analyze 请求体应携带对应 gender。
 * 运行：node tests/ui/gender.cjs（需先 npm start，或用 run-all.cjs）
 */
const { resolvePlaywright, assert, newPage, openApp, mockAnalyze, uploadProbe } = require('./helpers.cjs');

const RECS = [
  { name: '男士三七分短发', reason: 'r1', styling: 's1', id: 'side-part-classic', prompt: 'p1' },
  { name: '微卷背头', reason: 'r2', styling: 's2', id: 'slick-back', prompt: 'p2' },
  { name: '高颅顶蓬松短发', reason: 'r3', styling: 's3', id: 'high-volume-top', prompt: 'p3' },
];

(async () => {
  const { chromium } = resolvePlaywright();
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await newPage(browser);

  let analyzeBody = null;
  await mockAnalyze(
    page,
    { analysisId: 'test-id', description: '测试描述', recommendations: RECS, avoid: [], source: 'llm' },
    (body) => { analyzeBody = body; }
  );

  await openApp(page);
  const optionCount = await page.locator('#genderOptions .gender-option').count();
  assert(optionCount === 3, `性别选项应为 3 个，实际 ${optionCount}`);

  const uploadAndWait = async () => {
    analyzeBody = null;
    await uploadProbe(page);
    await page.waitForSelector('#recList .rec-card', { timeout: 20000 });
  };

  // 1) 选“男”再上传
  await page.click('#genderOptions .gender-option[data-gender="male"]');
  assert(await page.locator('#genderOptions .gender-option[data-gender="male"]').getAttribute('aria-checked') === 'true', '选中男后 aria-checked 应为 true');
  await uploadAndWait();
  assert(analyzeBody && analyzeBody.gender === 'male', `选男后请求 gender 应为 male，实际 ${JSON.stringify(analyzeBody?.gender)}`);
  console.log('✓ 选“男”上传 → analyze.gender = male');

  // 2) 重置 → 点“不指定”（性别偏好跨照片保留，重置不自动清除）
  await page.locator('#resetBtn').click();
  await page.waitForTimeout(400);
  await page.click('#genderOptions .gender-option[data-gender=""]');
  await uploadAndWait();
  assert(analyzeBody && !analyzeBody.gender, `不指定时 gender 应为空，实际 ${JSON.stringify(analyzeBody?.gender)}`);
  console.log('✓ 切回“不指定”上传 → analyze.gender 为空');

  // 3) 重置 → 女
  await page.locator('#resetBtn').click();
  await page.waitForTimeout(400);
  await page.click('#genderOptions .gender-option[data-gender="female"]');
  await uploadAndWait();
  assert(analyzeBody && analyzeBody.gender === 'female', `选女后请求 gender 应为 female，实际 ${JSON.stringify(analyzeBody?.gender)}`);
  console.log('✓ 选“女”上传 → analyze.gender = female');

  assert(page.errors.length === 0, `不应有页面错误：${JSON.stringify(page.errors)}`);
  await browser.close();
  console.log('GENDER PASS');
})().catch((error) => {
  console.error('GENDER FAIL', error);
  process.exit(1);
});
