/** 口令对话框、历史分页、按需加载详情和凭口令取图。 */
const { resolvePlaywright, assert, newPage, openApp, FIXTURE } = require('./helpers.cjs');

(async () => {
  const browser = await resolvePlaywright().chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await newPage(browser);
    const code = 'test-code';
    const imageUrl = '/uploads/e180310c-b3aa-4af8-a0aa-4e98efd8dcca.jpg';
    let imageAllowed = false;
    const queries = [];
    await page.route('**/api/history**', async (route) => {
      const request = route.request();
      if (request.headers()['x-access-code'] !== code) {
        return route.fulfill({ status: 401, json: { needCode: true } });
      }
      const url = new URL(request.url());
      if (url.pathname.endsWith('/g1')) {
        return route.fulfill({ json: { item: { id: 'g1', status: 'done', imageUrl, hairstyleName: '测试' } } });
      }
      queries.push(url.searchParams);
      const empty = url.searchParams.get('kind') === 'analyses';
      const more = Number(url.searchParams.get('offset')) > 0;
      const generations = empty ? [] : [{ id: more ? 'g2' : 'g1', createdAtMs: more ? 900 : 1000, status: 'done', hairstyleName: '测试' }];
      return route.fulfill({ json: { generations, pagination: { generations: { total: empty ? 0 : 2, hasMore: !empty && !more } } } });
    });
    await page.route('**/uploads/**', (route) => {
      imageAllowed = route.request().headers()['x-access-code'] === code && !route.request().url().includes(code);
      return route.fulfill({ path: FIXTURE });
    });

    await openApp(page);
    await page.click('#historyOpenBtn');
    await page.fill('#accessInput', 'wrong-code');
    await page.click('#accessSubmit');
    await page.waitForFunction(() => document.getElementById('historyStatus').textContent.includes('不正确'));
    assert(!await page.evaluate(() => sessionStorage.getItem('facefit-access-code')), '错误口令不能保留');
    await page.click('#historyRefreshBtn');
    await page.fill('#accessInput', code);
    await page.click('#accessSubmit');
    await page.click('#historyMoreBtn');
    await page.waitForFunction(() => document.querySelectorAll('.history-row').length === 2);
    assert(queries.length === 2 && queries[1].get('offset') === '20', '应分页读取摘要');
    assert(queries.every((q) => !q.has('detail')), '列表不应获取所有详情');
    await page.locator('.history-row').first().click();
    await page.waitForFunction(() => document.querySelector('.history-detail-image')?.naturalWidth > 0);
    assert(imageAllowed, '效果图应使用请求头口令');
    const url = await page.locator('.history-detail-image').getAttribute('src');
    assert(url.startsWith('blob:'), '浏览器使用临时地址显示图片');
    await page.click('#historyBackBtn');
    await page.locator('[data-history-kind="all"]').press('ArrowRight');
    await page.waitForSelector('#historyEmpty');
    await page.keyboard.press('Escape');
    assert(!await page.isVisible('#historyDialog'), 'Escape 应关闭弹窗');
    assert(!page.errors.length, JSON.stringify(page.errors));
    console.log('✓ 口令重输、分页摘要、凭口令取图、键盘切换与空状态');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error('ACCESS FAIL', error);
  process.exitCode = 1;
});
