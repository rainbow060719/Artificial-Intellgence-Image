/** 桌面常用操作：粘贴、键盘、隐私模式、重算偏好和防重复提交。 */
const { readFileSync } = require('node:fs');
const { resolvePlaywright, assert, newPage, openApp, FIXTURE } = require('./helpers.cjs');

(async () => {
  const browser = await resolvePlaywright().chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await newPage(browser, { width: 1366, height: 768 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const analyses = [];
    let submissions = 0;
    let remoteMasks = 0;
    page.on('request', (request) => {
      if (request.url().includes('storage.googleapis.com')) remoteMasks++;
      if (request.url().endsWith('/api/analyze')) analyses.push(request.postDataJSON());
    });
    await page.route('**/api/generate', async (route) => {
      submissions++;
      await route.fulfill({ status: 202, json: { taskId: 'test', status: 'queued', pollAfterMs: 500 } });
    });
    await openApp(page);
    const initial = await page.locator('#pickPhotoBtn').boundingBox();
    assert(initial.y + initial.height < 768, '桌面首屏应可选图');
    assert(await page.evaluate(() => document.getAnimations().length === 0), '减少动态时不应有持续动画');
    await page.locator('.gender-option.is-active').press('ArrowRight');
    assert(await page.locator('[data-gender=male]').getAttribute('aria-checked') === 'true', '键盘切换发型偏好');
    await page.check('#localOnly');
    await page.locator('#dropzone').focus();
    await page.evaluate((base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([bytes], 'portrait.jpg', { type: 'image/jpeg' }));
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, readFileSync(FIXTURE).toString('base64'));
    await page.waitForSelector('.rec-card', { timeout: 16000 });
    assert(analyses.length === 1 && analyses[0].gender === 'male', '粘贴只触发一次分析');
    assert(analyses[0].localOnly && !JSON.stringify(analyses[0]).includes('data:image'), '本机模式不上传照片');
    assert(!remoteMasks, '查看分割前无需请求分割模型');
    await page.locator('[data-view="landmarks"]').press('ArrowLeft');
    assert(await page.locator('#compareRange').isVisible(), '可用键盘切到增强对比');
    const aligned = await page.evaluate(() => ['originalCanvas', 'enhancedCanvas'].map((id) => {
      const el = document.getElementById(id);
      return el.width + 'x' + el.height;
    }));
    assert(aligned[0] === aligned[1], '增强前后尺寸一致');
    await page.locator('.rec-card').first().press('Enter');
    await page.waitForSelector('#genResultActions');
    assert(!submissions && !await page.isVisible('#genError'), '本机模式直接预览，不发生成请求');
    const download = page.waitForEvent('download');
    await page.click('#downloadLink');
    assert((await download).suggestedFilename().includes('preview'), '本机下载标注预览');
    console.log('✓ 粘贴、键盘、减少动态、无照片上传、本机合成与下载');
    await page.click('[data-gender=female]');
    assert(await page.isHidden('#recommendSection') && await page.isHidden('#generateSection'), '更改偏好应隐藏旧结果');
    await page.uncheck('#localOnly');
    await page.click('#showRecommendations');
    await page.waitForSelector('.rec-card');
    assert(analyses.length === 2 && analyses[1].gender === 'female' && analyses[1].image.startsWith('data:image/jpeg;'), '可直接切回 AI 推荐');
    await page.evaluate(() => {
      const card = document.querySelector('.rec-card');
      card.click();
      card.click();
    });
    await page.waitForSelector('#genStage[data-phase=queued]');
    assert(submissions === 1, '重复点击仅提交一次');
    await page.locator('#resetBtn').click();
    assert(await page.locator('#genImage').getAttribute('src') === null, '重置应清空结果图片');
    assert(await page.isVisible('#pickPhotoBtn'), '可继续选图');
    assert(!page.errors.length, JSON.stringify(page.errors));
    console.log('✓ 改偏好、重新推荐、防重复生成、重置');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error('DESKTOP FAIL', e);
  process.exitCode = 1;
});
