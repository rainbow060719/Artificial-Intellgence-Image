/**
 * 后端接口测试（不依赖真实大模型 / 不消耗 API 额度）。
 *
 * 运行：
 *   node --test tests/api.test.mjs
 *
 * 做法：
 *   1. 在测试进程内启动一个 Mock 硅基流动服务（/v1/chat/completions、/v1/images/generations）；
 *   2. 用临时 PORT 启动真实的 server/index.js，SF_API_BASE 指向 Mock；
 *   3. 覆盖 analyze / generate 正常路径与异常分支：
 *      - 未检测到人脸（NO_FACE）
 *      - 指标非法（INVALID_ANALYSIS）
 *      - 访问口令错误（401）
 *      - 生成超时（failed + 超时信息）
 *      - 历史记录筛选、分页、详情、非法参数
 *
 * 注意：测试用 FACE_FIT_DATA_DIR 指向临时目录，不会污染 data/facefit.db；
 *       FACE_FIT_UPLOAD_DIR 同样使用临时目录。
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ACCESS_CODE = 'test-access-code';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const IMAGE = `data:image/png;base64,${PNG.toString('base64')}`;

const METRICS = {
  faceLength: 680,
  cheekWidth: 500,
  foreheadWidth: 460,
  jawWidth: 400,
  chinWidth: 170,
  lowerFaceLength: 320,
  lengthWidthRatio: 1.36,
  lowerFaceRatio: 0.64,
  foreheadCheekRatio: 0.92,
  jawCheekRatio: 0.8,
  chinCheekRatio: 0.34,
  jawAngle: 136,
  chinAngle: 120,
  symmetry: 0.97,
};

const SCORE = { total: 96, level: '协调度较高', breakdown: [] };

function makePayload({ metrics = {}, shape = {}, score = {}, image = IMAGE } = {}) {
  return {
    metrics: { ...METRICS, ...metrics },
    shape: {
      type: 'oval',
      name: '鹅蛋脸',
      desc: '脸长宽比适中，轮廓柔和',
      confidence: 100,
      scores: { oval: 100, round: 80, square: 70, long: 60, heart: 50, diamond: 40 },
      runnerUp: { type: 'round', name: '圆脸', score: 80 },
      ...shape,
    },
    score: { ...SCORE, ...score },
    image,
  };
}

const ctx = {
  app: null,
  appBase: '',
  mockServer: null,
  mockBase: '',
  tmpDataDir: '',
};

function sendMockJson(res, status, data) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleMock(req, res) {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/files/test.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': PNG.length });
      res.end(PNG);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const body = JSON.parse((await readRequestBody(req)) || '{}');
      const system = String(body.messages?.[0]?.content || '');
      const user = body.messages?.[1]?.content;
      const userText = typeof user === 'string' ? user : JSON.stringify(user || '');

      // 视觉交叉校验：返回一个与几何算法一致的结果
      if (system.includes('人脸形态分析助手')) {
        return sendMockJson(res, 200, {
          choices: [{ message: { content: JSON.stringify({ faceType: 'oval', reason: 'Mock 视觉判断' }) } }],
          usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
          model: body.model,
        });
      }

      // 让心形脸的推荐请求失败，用于验证规则兜底。
      // 注意不能只匹配“心形脸”：发型库文案里也会出现这个脸型名。
      if (userText.includes('判定脸型：心形脸')) {
        return sendMockJson(res, 500, { error: { message: 'mock llm failure' } });
      }

      const content = [
        '```json',
        JSON.stringify({
          description: '根据几何指标与照片，脸型比例协调，整体气质清爽。',
          recommendations: [
            { name: '侧分纹理短发', reason: 'Mock 理由 1：露出额头，纵向拉长脸型。', styling: '顶部吹蓬，两侧修短。' },
            { name: '纹理烫短发', reason: 'Mock 理由 2：弱化横向宽度。', styling: '发根蓬松，避免贴头皮。' },
            { name: '八字刘海短发', reason: 'Mock 理由 3：修饰颧骨。', styling: '刘海吹出弧度。' },
          ],
          avoid: [
            { name: '微卷背头', reason: 'Mock 规避理由 1。' },
            { name: '内扣波波头', reason: 'Mock 规避理由 2。' },
          ],
        }),
        '```',
      ].join('\n');
      return sendMockJson(res, 200, {
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
        model: body.model,
      });
    }

    if (req.method === 'POST' && url.pathname === '/v1/images/generations') {
      const body = JSON.parse((await readRequestBody(req)) || '{}');
      if (String(body.prompt || '').includes('TIMEOUT_TRIGGER')) {
        // 故意拖过 IMAGE_TIMEOUT_MS，让后端自己触发 AbortController 超时
        const timer = setTimeout(() => {
          sendMockJson(res, 200, { images: [{ url: `${ctx.mockBase}/files/test.png` }] });
        }, 2000);
        timer.unref?.();
        res.on('close', () => clearTimeout(timer));
        return;
      }
      return sendMockJson(res, 200, {
        images: [{ url: `${ctx.mockBase}/files/test.png` }],
        timings: { inference: 0.02 },
        seed: 42,
      });
    }

    sendMockJson(res, 404, { error: `mock route not found: ${url.pathname}` });
  } catch (e) {
    sendMockJson(res, 500, { error: e.message });
  }
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForHealth(base, timeoutMs = 15000, child = ctx.app) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`FaceFit 服务提前退出，exitCode=${child.exitCode}`);
    }
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
      lastError = new Error(`health ${res.status}`);
    } catch (e) {
      lastError = e;
    }
    await delay(100);
  }
  throw new Error(`FaceFit 服务未在 ${timeoutMs}ms 内就绪：${lastError?.message || 'timeout'}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit').catch(() => {}), delay(2000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
}

async function apiAt(base, path, { method = 'GET', body, rawBody, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  let payload;
  if (rawBody !== undefined) {
    payload = rawBody;
    requestHeaders['Content-Type'] = 'application/json';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    requestHeaders['Content-Type'] = 'application/json';
  }
  const res = await fetch(base + path, { method, headers: requestHeaders, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json, text, headers: res.headers };
}

async function api(path, options) {
  if (!options?.method && /^\/api\/(generate|history)/.test(path)) {
    return apiAt(ctx.appBase, path, { headers: auth, ...options });
  }
  return apiAt(ctx.appBase, path, options);
}

const auth = { 'X-Access-Code': ACCESS_CODE };

async function pollTask(taskId, statuses, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    const res = await api(`/api/generate/${taskId}`);
    assert.equal(res.status, 200);
    last = res.body;
    if (statuses.includes(last.status)) return last;
    await delay(120);
  }
  throw new Error(`任务 ${taskId} 未在 ${timeoutMs}ms 内进入 ${statuses.join('/')}：${JSON.stringify(last)}`);
}

describe('FaceFit API', { concurrency: false }, () => {
  before(async () => {
    ctx.tmpDataDir = await mkdtemp(join(tmpdir(), 'facefit-api-'));
    ctx.mockServer = http.createServer((req, res) => {
      handleMock(req, res);
    });
    const mockPort = await listen(ctx.mockServer);
    ctx.mockBase = `http://127.0.0.1:${mockPort}`;

    const appPort = await freePort();
    ctx.appBase = `http://127.0.0.1:${appPort}`;
    ctx.app = spawn(process.execPath, [join(ROOT, 'server', 'index.js')], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(appPort),
        ACCESS_CODE,
        SF_API_KEY: 'test-key',
        SF_API_BASE: `${ctx.mockBase}/v1`,
        SF_TEXT_MODEL: 'mock-text',
        SF_VISION_MODEL: 'mock-vision',
        SF_USE_VISION_CHECK: '1',
        SF_EDIT_MODEL: 'Qwen/Qwen-Image-Edit',
        SF_FALLBACK_IMAGE_MODEL: '',
        REQUEST_TIMEOUT_MS: '4000',
        IMAGE_TIMEOUT_MS: '800',
        MAX_RETRY: '0',
        IMAGE_CONCURRENCY: '1',
        IMAGE_MIN_INTERVAL_MS: '0',
        FACE_FIT_DATA_DIR: ctx.tmpDataDir,
        FACE_FIT_UPLOAD_DIR: join(ctx.tmpDataDir, 'uploads'),
        NODE_ENV: 'test',
        NODE_NO_WARNINGS: '1',
      },
      // 沙箱环境下不能用 pipe 捕获子进程输出；健康检查足以判断启动结果
      stdio: 'ignore',
    });

    await waitForHealth(ctx.appBase);
  }, { timeout: 30000 });

  after(async () => {
    await stopChild(ctx.app);
    if (ctx.mockServer) {
      ctx.mockServer.closeAllConnections?.();
      await new Promise((resolve) => ctx.mockServer.close(resolve));
    }
    if (ctx.tmpDataDir) await rm(ctx.tmpDataDir, { recursive: true, force: true });
  });

  test('健康检查返回模型、存储与口令配置', async () => {
    const res = await api('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.apiKeyConfigured, true);
    assert.equal(res.body.accessCodeRequired, true);
    assert.ok(['sqlite', 'json'].includes(res.body.store));
    assert.equal(res.body.historyQuery, true);
    assert.equal(res.body.models.text, 'mock-text');
  });

  test('发型库接口返回完整列表', async () => {
    const res = await api('/api/hairstyles');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.body.hairstyles));
    assert.ok(res.body.hairstyles.length >= 8);
    assert.ok(res.body.hairstyles.every((item) => item.id && item.name && item.prompt));
  });

  test('静态页面与共享算法模块可访问', async () => {
    const home = await api('/');
    assert.equal(home.status, 200);
    assert.match(String(home.headers.get('content-type')), /text\/html/);
    const shared = await api('/shared/faceShape.js');
    assert.equal(shared.status, 200);
    assert.match(String(shared.headers.get('content-type')), /javascript/);
  });

  test('访问口令错误 / 缺失时返回 401', async () => {
    const body = makePayload();
    const missing = await api('/api/analyze', { method: 'POST', body });
    assert.equal(missing.status, 401);
    assert.equal(missing.body.code, 'ACCESS_CODE_REQUIRED');
    assert.equal(missing.body.needCode, true);

    const wrong = await api('/api/analyze', { method: 'POST', body, headers: { 'X-Access-Code': 'wrong' } });
    assert.equal(wrong.status, 401);

    const wrongGenerate = await api('/api/generate', {
      method: 'POST',
      body: { image: IMAGE, hairstyleName: '侧分纹理短发' },
      headers: { 'X-Access-Code': 'wrong' },
    });
    assert.equal(wrongGenerate.status, 401);

    const history = await apiAt(ctx.appBase, '/api/history?kind=analyses');
    assert.equal(history.status, 401);
  });

  test('静态资源支持条件请求和 HEAD，演示页可以加载', async () => {
    for (const path of ['/', '/enhance/demo.html', '/vendor/mediapipe/wasm/vision_wasm_internal.wasm', '/models/face_landmarker.task']) {
      const head = await api(path, { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(head.text, '');
      assert.ok(Number(head.headers.get('content-length')) > 0);
      const etag = head.headers.get('etag');
      assert.ok(etag);
      assert.equal((await api(path, { headers: { 'If-None-Match': etag } })).status, 304);
    }
  });

  test('拒绝非对象、错误类型和伪造图片', async () => {
    const plain = await fetch(ctx.appBase + '/api/analyze', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(plain.status, 415);
    for (const body of [null, [], 'test']) {
      const result = await api('/api/analyze', { method: 'POST', headers: auth, body });
      assert.equal(result.status, 400);
    }
    for (const image of ['data:image/png;base64,', 'data:image/png;base64,!!!!', IMAGE.replace('png', 'jpeg')]) {
      const result = await api('/api/analyze', { method: 'POST', headers: auth, body: makePayload({ image }) });
      assert.equal(result.body.code, 'INVALID_IMAGE');
    }
    for (const body of [makePayload({ shape: { type: 'constructor' } }), makePayload({ metrics: { symmetry: null } })]) {
      assert.equal((await api('/api/analyze', { method: 'POST', headers: auth, body })).status, 422);
    }
  });

  test('未检测到人脸 / 指标缺失返回 422 NO_FACE', async () => {
    const noFace = await api('/api/analyze', {
      method: 'POST',
      body: { faceDetected: false },
      headers: auth,
    });
    assert.equal(noFace.status, 422);
    assert.equal(noFace.body.code, 'NO_FACE');
    assert.match(noFace.body.error, /未检测到人脸/);

    const missing = await api('/api/analyze', { method: 'POST', body: {}, headers: auth });
    assert.equal(missing.status, 422);
    assert.equal(missing.body.code, 'NO_FACE');
  });

  test('指标越界 / 未知脸型返回 422 INVALID_ANALYSIS', async () => {
    const badMetric = await api('/api/analyze', {
      method: 'POST',
      body: makePayload({ metrics: { lengthWidthRatio: 9 } }),
      headers: auth,
    });
    assert.equal(badMetric.status, 422);
    assert.equal(badMetric.body.code, 'INVALID_ANALYSIS');

    const badShape = await api('/api/analyze', {
      method: 'POST',
      body: makePayload({ shape: { type: 'banana' } }),
      headers: auth,
    });
    assert.equal(badShape.status, 422);
    assert.equal(badShape.body.code, 'INVALID_ANALYSIS');
  });

  test('非法 JSON / 非法图片格式返回 400', async () => {
    const badJson = await api('/api/analyze', {
      method: 'POST',
      rawBody: '{bad json',
      headers: auth,
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.code, 'INVALID_JSON');

    const badImage = await api('/api/analyze', {
      method: 'POST',
      body: makePayload({ image: 'not-a-data-url' }),
      headers: auth,
    });
    assert.equal(badImage.status, 400);
    assert.equal(badImage.body.code, 'INVALID_IMAGE');
  });

  test('analyze 正常路径：大模型推荐 + 视觉交叉校验', async () => {
    const res = await api('/api/analyze', { method: 'POST', body: makePayload(), headers: auth });
    assert.equal(res.status, 200);
    assert.ok(res.body.analysisId);
    assert.equal(res.body.source, 'llm');
    assert.equal(res.body.recommendations.length, 3);
    assert.equal(res.body.avoid.length, 2);
    assert.equal(res.body.crossCheck.faceType, 'oval');
    assert.ok(res.body.usage.total_tokens > 0);
    ctx.analysisId = res.body.analysisId;
  });

  test('analyze 兜底路径：大模型失败时返回本地规则推荐', async () => {
    const res = await api('/api/analyze', {
      method: 'POST',
      body: makePayload({
        shape: { type: 'heart', name: '心形脸', desc: '额头较宽，下颌收窄', confidence: 90 },
      }),
      headers: auth,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.source, 'fallback');
    assert.ok(res.body.llmError);
    assert.ok(res.body.recommendations.length >= 1);
    ctx.fallbackAnalysisId = res.body.analysisId;
  });

  test('history 支持按脸型 / 来源 / 分页筛选，并返回总数', async () => {
    const all = await api('/api/history?kind=analyses&limit=10');
    assert.equal(all.status, 200);
    assert.ok(all.body.analyses.length >= 2);
    assert.ok(all.body.pagination.analyses.total >= 2);
    assert.equal(all.body.generations, undefined);

    const oval = await api('/api/history?kind=analyses&faceType=oval');
    assert.equal(oval.status, 200);
    assert.ok(oval.body.analyses.every((item) => item.faceType === 'oval'));
    assert.equal(oval.body.analyses[0].faceTypeName, '鹅蛋脸');

    const fallback = await api('/api/history?kind=analyses&source=fallback');
    assert.equal(fallback.status, 200);
    assert.ok(fallback.body.analyses.length >= 1);
    assert.ok(fallback.body.analyses.every((item) => item.recommendSrc === 'fallback'));

    const page = await api('/api/history?kind=analyses&limit=1&offset=0&order=asc');
    assert.equal(page.status, 200);
    assert.equal(page.body.analyses.length, 1);
    assert.equal(page.body.pagination.analyses.returned, 1);
    assert.equal(page.body.pagination.analyses.hasMore, true);

    const page2 = await api('/api/history?kind=analyses&limit=1&offset=1&order=asc');
    assert.equal(page2.body.pagination.analyses.hasMore, false);
  });

  test('history 非法查询参数返回 400', async () => {
    for (const path of [
      '/api/history?kind=banana',
      '/api/history?limit=0',
      '/api/history?limit=101',
      '/api/history?faceType=banana',
      '/api/history?status=unknown',
      '/api/history?since=not-a-date',
      '/api/history?since=9007199254740991',
      '/api/history?minScore=90&maxScore=10',
    ]) {
      const res = await api(path);
      assert.equal(res.status, 400, path);
      assert.equal(res.body.code, 'INVALID_QUERY', path);
    }
  });

  test('history 详情返回指标与推荐 JSON', async () => {
    const res = await api(`/api/history/${ctx.analysisId}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.kind, 'analysis');
    assert.equal(res.body.item.faceType, 'oval');
    assert.ok(res.body.item.metrics.lengthWidthRatio > 0);
    assert.ok(Array.isArray(res.body.item.recommendation.recommendations));

    const missing = await api('/api/history/not-a-real-id');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'HISTORY_NOT_FOUND');
  });

  test('history 支持时间、分数、关键词与详情筛选', async () => {
    const oldest = await api('/api/history?kind=analyses&limit=1&order=asc');
    assert.equal(oldest.status, 200);
    const since = oldest.body.analyses[0].createdAtMs;

    const recent = await api(`/api/history?kind=analyses&since=${since}`);
    assert.equal(recent.status, 200);
    assert.ok(recent.body.analyses.length >= 1);
    assert.ok(recent.body.analyses.every((item) => item.createdAtMs >= since));

    const before = await api(`/api/history?kind=analyses&until=${since - 1}`);
    assert.equal(before.status, 200);
    assert.equal(before.body.analyses.length, 0);

    const highScore = await api('/api/history?kind=analyses&minScore=90&maxScore=100');
    assert.equal(highScore.status, 200);
    assert.ok(highScore.body.analyses.length >= 1);
    assert.ok(highScore.body.analyses.every((item) => item.totalScore >= 90 && item.totalScore <= 100));

    const byKeyword = await api(`/api/history?kind=analyses&q=${encodeURIComponent('侧分纹理短发')}&detail=1`);
    assert.equal(byKeyword.status, 200);
    assert.ok(byKeyword.body.analyses.length >= 1);
    assert.ok(byKeyword.body.analyses[0].metrics);

  });

  test('generate 参数校验：缺字段 / 非法 analysisId', async () => {
    const missing = await api('/api/generate', { method: 'POST', body: {}, headers: auth });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, 'MISSING_FIELDS');

    const badImage = await api('/api/generate', {
      method: 'POST',
      body: { image: 'x', hairstyleName: '侧分纹理短发' },
      headers: auth,
    });
    assert.equal(badImage.status, 400);
    assert.equal(badImage.body.code, 'INVALID_IMAGE');

    const badAnalysis = await api('/api/generate', {
      method: 'POST',
      body: { analysisId: 'nope', image: IMAGE, hairstyleName: '侧分纹理短发' },
      headers: auth,
    });
    assert.equal(badAnalysis.status, 404);
    assert.equal(badAnalysis.body.code, 'ANALYSIS_NOT_FOUND');
  });

  test('generate 正常路径：入队 → 轮询 done → 图片可下载', async () => {
    const submitted = await api('/api/generate', {
      method: 'POST',
      body: {
        analysisId: ctx.analysisId,
        image: IMAGE,
        hairstyleName: '侧分纹理短发',
        hairstylePrompt: '侧分纹理短发，顶部蓬松',
        shapeName: '鹅蛋脸',
      },
      headers: auth,
    });
    assert.equal(submitted.status, 202);
    assert.ok(submitted.body.taskId);
    // createJob 会立即启动队列，返回时可能已经是 running
    assert.ok(['queued', 'running'].includes(submitted.body.status));
    assert.equal(submitted.body.pollUrl, `/api/generate/${submitted.body.taskId}`);

    const done = await pollTask(submitted.body.taskId, ['done', 'failed']);
    assert.equal(done.status, 'done', done.error || '');
    assert.equal(done.progress, 100);
    assert.equal(done.model, 'Qwen/Qwen-Image-Edit');
    assert.match(done.imageUrl, /^\/uploads\//);
    ctx.generationId = submitted.body.taskId;

    for (const path of [done.imageUrl, submitted.body.pollUrl, '/api/history', '/api/history/' + ctx.analysisId]) {
      const denied = await apiAt(ctx.appBase, path);
      assert.equal(denied.status, 401, path);
      assert.equal(denied.body.needCode, true);
    }
    const image = await fetch(ctx.appBase + done.imageUrl, { headers: auth });
    assert.match(image.headers.get('cache-control'), /no-store/);
    assert.equal(image.status, 200);
    assert.match(String(image.headers.get('content-type')), /image\/png/);
    const bytes = Buffer.from(await image.arrayBuffer());
    assert.ok(bytes.length > 0);
  });

  test('generate 超时：任务失败且错误含“超时”', async () => {
    const submitted = await api('/api/generate', {
      method: 'POST',
      body: {
        analysisId: ctx.analysisId,
        image: IMAGE,
        hairstyleName: '超时测试发型',
        hairstylePrompt: 'TIMEOUT_TRIGGER',
        shapeName: '鹅蛋脸',
      },
      headers: auth,
    });
    assert.equal(submitted.status, 202);

    const failed = await pollTask(submitted.body.taskId, ['done', 'failed'], 10000);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.progress, 100);
    assert.match(failed.error, /超时/);
    ctx.failedGenerationId = submitted.body.taskId;
  });

  test('history 支持按生成状态 / 发型名筛选，并可查生成详情', async () => {
    const done = await api('/api/history?kind=generations&status=done&limit=10');
    assert.equal(done.status, 200);
    assert.ok(done.body.generations.length >= 1);
    assert.ok(done.body.generations.every((item) => item.status === 'done'));
    assert.ok(done.body.generations.some((item) => item.id === ctx.generationId));

    const failed = await api('/api/history?kind=generations&status=failed&limit=10');
    assert.equal(failed.status, 200);
    assert.ok(failed.body.generations.some((item) => item.id === ctx.failedGenerationId));

    const byName = await api('/api/history?kind=generations&q=侧分&detail=1');
    assert.equal(byName.status, 200);
    assert.ok(byName.body.generations.length >= 1);
    assert.ok(byName.body.generations[0].hairstylePrompt);

    const detail = await api(`/api/history/${ctx.generationId}?kind=generations`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.kind, 'generation');
    assert.equal(detail.body.item.status, 'done');

    const byModel = await api('/api/history?kind=generations&model=Qwen');
    assert.equal(byModel.status, 200);
    assert.ok(byModel.body.generations.length >= 1);
    assert.ok(byModel.body.generations.every((item) => String(item.model).includes('Qwen')));

    const byAnalysis = await api(`/api/history?kind=generations&analysisId=${ctx.analysisId}`);
    assert.equal(byAnalysis.status, 200);
    assert.ok(byAnalysis.body.generations.length >= 2);
    assert.ok(byAnalysis.body.generations.every((item) => item.analysisId === ctx.analysisId));
  });

  test('即使没有轮询任务，历史中仍然会保存最终结果', async () => {
    const submitted = await api('/api/generate', { method: 'POST', headers: auth, body: { image: IMAGE, hairstyleName: '无需轮询' } });
    assert.equal(submitted.status, 202);
    let item;
    for (let i = 0; i < 30; i++) {
      await delay(100);
      item = (await api('/api/history/' + submitted.body.taskId)).body.item;
      if (item.status === 'done') break;
    }
    assert.equal(item.status, 'done');
    assert.ok(item.imageUrl.endsWith('.png'));
    assert.ok(item.updatedAt >= item.createdAt);
  });

  test('仅规则推荐不调用外部模型，尊重偏好且提供完整发型描述', async () => {
    const body = { ...makePayload({ image: null }), localOnly: true, gender: 'female' };
    const res = await api('/api/analyze', { method: 'POST', headers: auth, body });
    assert.equal(res.body.localPreview, true);
    assert.equal(res.body.source, 'fallback');
    assert.equal(res.body.crossCheck, undefined);
    const styles = (await api('/api/hairstyles')).body.hairstyles;
    assert.equal(res.body.recommendations.length, 3);
    for (const rec of res.body.recommendations) {
      const style = styles.find((s) => s.id === rec.id);
      assert.notEqual(style.gender, 'male');
      assert.equal(rec.prompt, style.prompt);
    }
  });

  test('未知生成任务返回 404', async () => {
    const res = await api('/api/generate/not-a-real-task');
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'TASK_NOT_FOUND');
  });

  test('未知 API 返回 404', async () => {
    const res = await api('/api/nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'NOT_FOUND');
  });

  test('请求体超过上限时返回 413 JSON，后续请求正常', async () => {
    const res = await api('/api/analyze', { method: 'POST', headers: auth, rawBody: ' '.repeat(20 * 1024 * 1024 + 1) });
    assert.equal(res.status, 413);
    assert.equal(res.body.code, 'PAYLOAD_TOO_LARGE');
    assert.equal((await api('/api/health')).status, 200);
  });

  test('队列容量、间隔等待和重启恢复，完成结果保留，未完成任务标记中断', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'facefit-restart-'));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const launch = () => spawn(process.execPath, [join(ROOT, 'server/index.js')], {
      stdio: 'ignore',
      env: {
        ...process.env, PORT: String(port), ACCESS_CODE: '', SF_API_KEY: 'mock-only',
        SF_API_BASE: ctx.mockBase + '/v1', SF_EDIT_MODEL: 'mock-edit', SF_FALLBACK_IMAGE_MODEL: '',
        FACE_FIT_DATA_DIR: dir, FACE_FIT_UPLOAD_DIR: join(dir, 'uploads'),
        IMAGE_CONCURRENCY: '2', IMAGE_MIN_INTERVAL_MS: '30000', IMAGE_QUEUE_LIMIT: '1',
      },
    });
    const submit = () => apiAt(base, '/api/generate', { method: 'POST', body: { image: IMAGE, hairstyleName: '测试发型' } });
    let child = launch();
    try {
      await waitForHealth(base, 15000, child);
      const first = await submit();
      assert.equal(first.status, 202);
      const second = await submit();
      assert.equal(second.body.status, 'queued');
      assert.equal(second.body.queuePosition, 1);
      const third = await submit();
      assert.equal(third.status, 429);
      assert.equal(third.body.code, 'QUEUE_FULL');
      let done;
      for (let i = 0; i < 25; i++) {
        await delay(100);
        done = (await apiAt(base, first.body.pollUrl)).body;
        if (done.status === 'done') break;
      }
      assert.equal(done.status, 'done');
      await stopChild(child);
      child = launch();
      await waitForHealth(base, 15000, child);
      const restored = (await apiAt(base, first.body.pollUrl)).body;
      assert.equal(restored.status, 'done');
      assert.equal(restored.imageUrl, done.imageUrl);
      assert.equal(restored.updatedAt, done.updatedAt);
      assert.equal((await apiAt(base, restored.imageUrl)).status, 200);
      const failed = (await apiAt(base, second.body.pollUrl)).body;
      assert.equal(failed.status, 'failed');
      assert.match(failed.error, /重启/);
    } finally {
      await stopChild(child);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('JSON 存储降级路径可用（FACE_FIT_STORE=json）', async () => {
    const port = await freePort();
    const dataDir = await mkdtemp(join(tmpdir(), 'facefit-json-'));
    const base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, [join(ROOT, 'server', 'index.js')], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        ACCESS_CODE: '',
        SF_API_KEY: 'test-key',
        SF_API_BASE: `${ctx.mockBase}/v1`,
        SF_TEXT_MODEL: 'mock-text',
        SF_VISION_MODEL: 'mock-vision',
        SF_USE_VISION_CHECK: '1',
        SF_EDIT_MODEL: 'Qwen/Qwen-Image-Edit',
        REQUEST_TIMEOUT_MS: '4000',
        MAX_RETRY: '0',
        FACE_FIT_DATA_DIR: dataDir,
        FACE_FIT_STORE: 'json',
        FACE_FIT_UPLOAD_DIR: join(dataDir, 'uploads'),
        NODE_ENV: 'test',
        NODE_NO_WARNINGS: '1',
      },
      stdio: 'ignore',
    });
    try {
      await waitForHealth(base, 15000, child);
      const health = await apiAt(base, '/api/health');
      assert.equal(health.body.store, 'json');

      const analyzed = await apiAt(base, '/api/analyze', { method: 'POST', body: makePayload() });
      assert.equal(analyzed.status, 200);
      assert.equal(analyzed.body.source, 'llm');

      const history = await apiAt(base, '/api/history?kind=analyses');
      assert.equal(history.status, 200);
      assert.equal(history.body.pagination.analyses.total, 1);
      assert.equal(history.body.analyses[0].faceType, 'oval');
      assert.equal(history.body.analyses[0].faceTypeName, '鹅蛋脸');

      const raw = JSON.parse(await readFile(join(dataDir, 'facefit.json'), 'utf8'));
      assert.equal(raw.analyses.length, 1);
      assert.equal(raw.analyses[0].face_type, 'oval');
    } finally {
      await stopChild(child);
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
