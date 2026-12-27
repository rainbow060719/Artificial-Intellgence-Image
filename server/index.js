/**
 * FaceFit 后端入口：零依赖 HTTP 服务（Node 内置 http）。
 *
 * 接口一览：
 *   GET  /api/health              健康检查 + 当前模型配置
 *   GET  /api/hairstyles          发型库
 *   GET  /api/history             历史记录（支持筛选、分页、详情）
 *   GET  /api/history/:id         单条历史详情
 *   POST /api/analyze             脸型指标 → 大模型描述与发型推荐
 *   POST /api/generate            提交效果图生成任务
 *   GET  /api/generate/:id        查询任务状态
 *
 * 安全约定：
 *   - 设置 ACCESS_CODE 后，分析、生成、历史和效果图均需 X-Access-Code；
 *   - 请求体上限 20MB，只接受 JSON；
 *   - 静态文件做了目录穿越校验。
 */
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config, ROOT } from './config.js';
import { validImageDataUrl } from './lib/images.js';
import { recommend, fallbackRecommend, HAIRSTYLES } from './lib/recommend.js';
import { createJob, getJob, UPLOAD_DIR } from './lib/generate.js';
import db, {
  saveAnalysis,
  queryAnalyses,
  queryGenerations,
  getAnalysis,
  getGeneration,
  markInterruptedGenerations,
} from './lib/store.js';
import { FACE_TYPES } from '../shared/faceShape.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
};

const MAX_BODY = 20 * 1024 * 1024; // 20MB，足够放一张 base64 照片
const MAX_TEXT = {
  hairstyleName: 80,
  hairstylePrompt: 500,
  shapeName: 40,
  analysisId: 80,
  model: 120,
  q: 100,
};

const KIND_VALUES = new Set(['all', 'analyses', 'generations']);
const STATUS_VALUES = new Set(['queued', 'running', 'done', 'failed']);
const SOURCE_VALUES = new Set(['llm', 'fallback']);

function apiError(statusCode, message, code, detail) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.apiCode = code;
  err.detail = detail;
  return err;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    req.resume();
    throw apiError(415, '请使用 application/json', 'UNSUPPORTED_MEDIA_TYPE');
  }
  const tooLarge = () => apiError(413, '请求体过大（上限 20 MB）', 'PAYLOAD_TOO_LARGE');
  if (Number(req.headers['content-length']) > MAX_BODY) {
    req.resume();
    throw tooLarge();
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    function receive(chunk) {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.off('data', receive);
        chunks.length = 0;
        req.resume();
        reject(tooLarge());
        return;
      }
      chunks.push(chunk);
    }
    req.on('data', receive);
    req.on('end', () => {
      if (size > MAX_BODY) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
        resolve(body);
      } catch {
        reject(apiError(400, '请求体必须是 JSON 对象', 'INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, baseDir, relPath, privateFile = false) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  const base = resolve(baseDir);
  const filePath = resolve(base, normalize(relPath));
  const info = filePath.startsWith(base + sep) && await stat(filePath).catch(() => null);
  if (!info || !info.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('404 Not Found');
  }
  if (privateFile) {
    res.setHeader('Cache-Control', 'private, no-store');
  } else {
    const etag = `W/"${info.size}-${Math.trunc(info.mtimeMs)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', /^(vendor|models)\//.test(relPath) ? 'public, max-age=86400' : 'no-cache');
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      return res.end();
    }
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': info.size,
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(filePath), res);
}

// ---------------------------------------------------------------- 历史查询参数
function textParam(raw, name, max = 100) {
  if (raw === null || raw === undefined || raw === '') return null;
  const value = String(raw).trim();
  if (!value) return null;
  if (value.length > max) throw apiError(400, `${name} 最长 ${max} 个字符`, 'INVALID_QUERY');
  return value;
}

function enumParam(raw, name, allowed, fallback = null) {
  const value = textParam(raw, name, 40);
  if (value === null) return fallback;
  if (!allowed.has(value)) {
    throw apiError(400, `${name} 只能是 ${[...allowed].join(' / ')}`, 'INVALID_QUERY');
  }
  return value;
}

function intParam(raw, name, { fallback, min, max }) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(String(raw))) throw apiError(400, `${name} 必须是整数`, 'INVALID_QUERY');
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw apiError(400, `${name} 必须在 ${min}–${max} 之间`, 'INVALID_QUERY');
  }
  return n;
}

function timeParam(raw, name) {
  if (raw === null || raw === undefined || raw === '') return null;
  const value = String(raw).trim();
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0 || n > 8640000000000000) throw apiError(400, `${name} 不是合法时间戳`, 'INVALID_QUERY');
    return n;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw apiError(400, `${name} 不是合法时间（支持 ISO 8601 或毫秒时间戳）`, 'INVALID_QUERY');
  return ms;
}

function boolParam(raw, name, fallback = false) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const value = String(raw).toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  throw apiError(400, `${name} 只能是 true/false 或 1/0`, 'INVALID_QUERY');
}

function parseHistoryQuery(url) {
  const params = url.searchParams;
  const kind = enumParam(params.get('kind'), 'kind', KIND_VALUES, 'all');
  const limit = intParam(params.get('limit'), 'limit', { fallback: 20, min: 1, max: 100 });
  const offset = intParam(params.get('offset'), 'offset', { fallback: 0, min: 0, max: 1_000_000 });
  const order = enumParam(params.get('order'), 'order', new Set(['asc', 'desc']), 'desc');
  const faceType = enumParam(params.get('faceType'), 'faceType', new Set(Object.keys(FACE_TYPES)), null);
  const source = enumParam(params.get('source'), 'source', SOURCE_VALUES, null);
  const status = enumParam(params.get('status'), 'status', STATUS_VALUES, null);
  const minScore = params.has('minScore') ? intParam(params.get('minScore'), 'minScore', { fallback: null, min: 0, max: 100 }) : null;
  const maxScore = params.has('maxScore') ? intParam(params.get('maxScore'), 'maxScore', { fallback: null, min: 0, max: 100 }) : null;
  if (minScore !== null && maxScore !== null && minScore > maxScore) {
    throw apiError(400, 'minScore 不能大于 maxScore', 'INVALID_QUERY');
  }
  const since = timeParam(params.get('since'), 'since');
  const until = timeParam(params.get('until'), 'until');
  if (since !== null && until !== null && since > until) {
    throw apiError(400, 'since 不能晚于 until', 'INVALID_QUERY');
  }
  const detail = boolParam(params.get('detail'), 'detail', false);
  const model = textParam(params.get('model'), 'model', MAX_TEXT.model);
  const analysisId = textParam(params.get('analysisId'), 'analysisId', MAX_TEXT.analysisId);
  const q = textParam(params.get('q'), 'q', MAX_TEXT.q);

  const query = {
    kind,
    limit,
    offset,
    order,
    faceType,
    source,
    status,
    model,
    analysisId,
    minScore,
    maxScore,
    since,
    until,
    q,
    detail,
  };
  const applied = {
    ...query,
    since: since === null ? null : new Date(since).toISOString(),
    until: until === null ? null : new Date(until).toISOString(),
  };
  return { ...query, applied };
}

function handleHistory(url, res) {
  const q = parseHistoryQuery(url);
  const payload = {
    kind: q.kind,
    filters: q.applied,
    pagination: { limit: q.limit, offset: q.offset, order: q.order },
  };
  if (q.kind === 'all' || q.kind === 'analyses') {
    const result = queryAnalyses(q);
    payload.analyses = result.items;
    payload.pagination.analyses = {
      total: result.total,
      returned: result.items.length,
      hasMore: result.hasMore,
    };
  }
  if (q.kind === 'all' || q.kind === 'generations') {
    const result = queryGenerations(q);
    payload.generations = result.items;
    payload.pagination.generations = {
      total: result.total,
      returned: result.items.length,
      hasMore: result.hasMore,
    };
  }
  return sendJson(res, 200, payload);
}

function handleHistoryDetail(url, res) {
  const raw = url.pathname.slice('/api/history/'.length);
  if (!raw || raw.includes('/')) throw apiError(400, '历史记录 ID 不合法', 'INVALID_HISTORY_ID');
  let id;
  try {
    id = decodeURIComponent(raw);
  } catch {
    throw apiError(400, '历史记录 ID 编码不合法', 'INVALID_HISTORY_ID');
  }
  if (id.length > 80) throw apiError(400, '历史记录 ID 过长', 'INVALID_HISTORY_ID');
  const kind = enumParam(url.searchParams.get('kind'), 'kind', new Set(['all', 'analyses', 'generations']), 'all');

  const analysis = kind === 'generations' ? null : getAnalysis(id);
  const generation = kind === 'analyses' ? null : getGeneration(id);
  if (!analysis && !generation) {
    return sendJson(res, 404, { error: '历史记录不存在', code: 'HISTORY_NOT_FOUND' });
  }
  if (analysis && generation) {
    return sendJson(res, 200, { kind: 'analysis', item: analysis, also: { kind: 'generation', item: generation } });
  }
  return sendJson(res, 200, analysis ? { kind: 'analysis', item: analysis } : { kind: 'generation', item: generation });
}

// ---------------------------------------------------------------- 分析入参与校验
const REQUIRED_METRICS = [
  'lengthWidthRatio',
  'lowerFaceRatio',
  'foreheadCheekRatio',
  'jawCheekRatio',
  'chinCheekRatio',
  'jawAngle',
  'symmetry',
];

function assertImageDataUrl(value) {
  if (!validImageDataUrl(value)) {
    throw apiError(400, '请提供不超过 10 MB 的 JPEG、PNG 或 WebP 图片（Base64）', 'INVALID_IMAGE');
  }
}

/**
 * 校验前端传来的脸型分析结果。
 *
 * 没检测到人脸时前端根本不会调用 /api/analyze，但接口仍做一层防御：
 *   - faceDetected === false 或缺少 metrics/shape/score → 422 NO_FACE；
 *   - 指标缺字段、超出物理范围、脸型类别未知 → 422 INVALID_ANALYSIS。
 */
function normalizeAnalyzePayload(body) {
  if (body.faceDetected === false) {
    throw apiError(422, '未检测到人脸，请上传一张正面清晰的照片', 'NO_FACE');
  }
  const { metrics, shape, score, image } = body;
  if (
    !metrics || typeof metrics !== 'object' || Array.isArray(metrics) ||
    !shape || typeof shape !== 'object' || Array.isArray(shape) ||
    !score || typeof score !== 'object' || Array.isArray(score)
  ) {
    throw apiError(422, '未检测到有效人脸数据：缺少 metrics / shape / score', 'NO_FACE');
  }

  const missing = REQUIRED_METRICS.filter((key) => !Number.isFinite(metrics[key]));
  if (missing.length) {
    throw apiError(422, `人脸指标不完整：缺少 ${missing.join('、')}`, 'INVALID_ANALYSIS', { missing });
  }

  const invalid = [];
  for (const key of ['lengthWidthRatio', 'lowerFaceRatio', 'foreheadCheekRatio', 'jawCheekRatio', 'chinCheekRatio']) {
    const value = Number(metrics[key]);
    if (value <= 0 || value > 5) invalid.push(`${key}=${value}`);
  }
  const jawAngle = Number(metrics.jawAngle);
  if (jawAngle <= 0 || jawAngle >= 180) invalid.push(`jawAngle=${jawAngle}`);
  const symmetry = Number(metrics.symmetry);
  if (symmetry < 0 || symmetry > 1) invalid.push(`symmetry=${symmetry}`);
  if (invalid.length) {
    throw apiError(422, `人脸指标超出合理范围：${invalid.join('、')}`, 'INVALID_ANALYSIS', { invalid });
  }

  if (typeof shape.type !== 'string' || !Object.hasOwn(FACE_TYPES, shape.type)) {
    throw apiError(422, '未知脸型类别', 'INVALID_ANALYSIS');
  }
  const confidence = shape.confidence;
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 100) {
    throw apiError(422, 'shape.confidence 必须在 0–100 之间', 'INVALID_ANALYSIS');
  }
  const total = score.total;
  if (!Number.isFinite(total) || total < 0 || total > 100) {
    throw apiError(422, 'score.total 必须在 0–100 之间', 'INVALID_ANALYSIS');
  }
  if (image !== undefined && image !== null && image !== '') assertImageDataUrl(image);
  // 仅保存分析字段，避免把额外的大文件或意外传入的照片写进历史。
  if (JSON.stringify({ metrics, shape, score }).length > 16384) {
    throw apiError(422, '分析数据过长', 'INVALID_ANALYSIS');
  }

  // 性别偏好：male / female，其余值一律视为未指定
  const genderRaw = typeof body.gender === 'string' ? body.gender.trim().toLowerCase() : '';
  const gender = genderRaw === 'male' || genderRaw === 'female' ? genderRaw : '';

  return {
    metrics,
    shape: {
      ...shape,
      name: FACE_TYPES[shape.type].name,
      desc: FACE_TYPES[shape.type].desc,
      confidence: Math.round(confidence * 10) / 10,
      runnerUp:
        shape.runnerUp && typeof shape.runnerUp === 'object'
          ? shape.runnerUp
          : { type: '', name: '无明显次要倾向', score: 0 },
    },
    score: { ...score, total: Math.round(total), level: score.level || '—' },
    image: image || null,
    gender,
  };
}

// ---------------------------------------------------------------- API 路由
async function handleApi(req, res, url) {
  const path = url.pathname;

  if (req.method === 'GET' && path === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      apiKeyConfigured: Boolean(config.apiKey),
      accessCodeRequired: Boolean(config.accessCode),
      store: db ? 'sqlite' : 'json',
      historyQuery: true,
      models: {
        text: config.textModel,
        vision: config.useVisionCheck ? config.visionModel : null,
        edit: config.editModel,
        fallbackImage: config.fallbackImageModel,
      },
    });
  }

  if (req.method === 'GET' && path === '/api/hairstyles') {
    return sendJson(res, 200, { hairstyles: HAIRSTYLES });
  }

  if (req.method === 'GET' && path === '/api/history') {
    return handleHistory(url, res);
  }

  if (req.method === 'GET' && path.startsWith('/api/history/')) {
    return handleHistoryDetail(url, res);
  }

  // POST /api/analyze —— 接收前端算好的几何指标，交给大模型生成描述与推荐
  if (req.method === 'POST' && path === '/api/analyze') {
    const body = await readJsonBody(req);
    const payload = normalizeAnalyzePayload(body);
    const localPreview = !config.apiKey || body.localOnly === true;
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const rec = localPreview
      ? fallbackRecommend(payload)
      : await recommend({
          metrics: payload.metrics,
          shape: payload.shape,
          score: payload.score,
          imageDataUrl: payload.image,
          gender: payload.gender,
          signal: controller.signal,
        });
    if (res.destroyed) return;
    const analysisId = randomUUID();
    saveAnalysis({
      id: analysisId,
      faceType: payload.shape.type,
      confidence: payload.shape.confidence,
      totalScore: payload.score.total,
      metrics: payload.metrics,
      shape: payload.shape,
      score: payload.score,
      recommend: rec,
      recommendSrc: rec.source,
    });
    return sendJson(res, 200, { analysisId, localPreview, ...rec });
  }

  // POST /api/generate —— 提交效果图任务（异步，前端轮询）
  if (req.method === 'POST' && path === '/api/generate') {
    const body = await readJsonBody(req);
    const { analysisId, image, hairstyleName, hairstylePrompt, shapeName } = body;
    if (!image || !hairstyleName) {
      throw apiError(400, '缺少 image / hairstyleName', 'MISSING_FIELDS');
    }
    assertImageDataUrl(image);
    if (typeof hairstyleName !== 'string' || !hairstyleName.trim() || hairstyleName.trim().length > MAX_TEXT.hairstyleName) {
      throw apiError(400, `hairstyleName 必须是 1–${MAX_TEXT.hairstyleName} 个字符`, 'INVALID_HAIRSTYLE');
    }
    if (hairstylePrompt !== undefined && hairstylePrompt !== null && hairstylePrompt !== '') {
      if (typeof hairstylePrompt !== 'string' || hairstylePrompt.length > MAX_TEXT.hairstylePrompt) {
        throw apiError(400, `hairstylePrompt 最长 ${MAX_TEXT.hairstylePrompt} 个字符`, 'INVALID_HAIRSTYLE');
      }
    }
    if (shapeName !== undefined && shapeName !== null && shapeName !== '') {
      if (typeof shapeName !== 'string' || shapeName.length > MAX_TEXT.shapeName) {
        throw apiError(400, `shapeName 最长 ${MAX_TEXT.shapeName} 个字符`, 'INVALID_HAIRSTYLE');
      }
    }
    if (analysisId) {
      if (typeof analysisId !== 'string' || analysisId.length > MAX_TEXT.analysisId) {
        throw apiError(400, 'analysisId 不合法', 'INVALID_ANALYSIS_ID');
      }
      if (!getAnalysis(analysisId)) {
        throw apiError(404, 'analysisId 对应的分析记录不存在', 'ANALYSIS_NOT_FOUND');
      }
    }

    const job = createJob({
      analysisId: analysisId || null,
      imageDataUrl: image,
      hairstyleName: hairstyleName.trim(),
      hairstylePrompt: (hairstylePrompt || hairstyleName).trim(),
      shapeName: shapeName || '',
    });
    return sendJson(res, 202, {
      taskId: job.id,
      status: job.status,
      phase: job.phase,
      progress: job.progress,
      queuePosition: job.queuePosition,
      pollUrl: `/api/generate/${job.id}`,
      pollAfterMs: 2000,
    });
  }

  // GET /api/generate/:id —— 查询任务
  if (req.method === 'GET' && path.startsWith('/api/generate/')) {
    const id = path.slice('/api/generate/'.length);
    if (!id || id.includes('/')) {
      return sendJson(res, 400, { error: '任务 ID 不合法', code: 'INVALID_TASK_ID' });
    }
    const job = getJob(id);
    if (!job) return sendJson(res, 404, { error: '任务不存在', code: 'TASK_NOT_FOUND' });
    const terminal = job.status === 'done' || job.status === 'failed';
    return sendJson(res, 200, {
      taskId: job.id,
      status: job.status,
      phase: job.phase || job.status,
      progress: Number.isFinite(job.progress) ? job.progress : job.status === 'done' ? 100 : 0,
      queuePosition: job.status === 'queued' ? job.queuePosition ?? null : null,
      imageUrl: job.imageUrl,
      model: job.model,
      note: job.note,
      error: job.error,
      hairstyleName: job.hairstyleName,
      createdAt: new Date(job.createdAt).toISOString(),
      updatedAt: new Date(job.updatedAt).toISOString(),
      pollAfterMs: terminal ? null : 2000,
    });
  }

  return sendJson(res, 404, { error: '未知接口', code: 'NOT_FOUND' });
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const privateRoute = path.startsWith('/uploads/') || /^\/api\/(history|generate|analyze)(\/|$)/.test(path);
    if (config.accessCode && privateRoute && req.headers['x-access-code'] !== config.accessCode) {
      req.resume();
      return sendJson(res, 401, { error: '需要访问口令', code: 'ACCESS_CODE_REQUIRED', needCode: true });
    }
    if (path.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (path.startsWith('/uploads/')) {
      if (!/^\/uploads\/[\da-f-]{36}\.(jpg|png|webp)$/i.test(path)) throw apiError(404, '图片不存在', 'NOT_FOUND');
      return await serveStatic(req, res, UPLOAD_DIR, path.slice('/uploads/'.length), true);
    }
    if (path.startsWith('/shared/')) {
      return await serveStatic(req, res, join(ROOT, 'shared'), path.slice('/shared/'.length));
    }
    if (path === '/enhance/demo.html') {
      return await serveStatic(req, res, join(ROOT, 'enhance'), 'demo.html');
    }
    // demo.html 也支持直接用文件方式打开，保留其相对路径。
    if (path === '/public/enhance.js') {
      return await serveStatic(req, res, join(ROOT, 'public'), 'enhance.js');
    }
    const rel = path === '/' ? 'index.html' : path.slice(1);
    return await serveStatic(req, res, join(ROOT, 'public'), rel);
  } catch (e) {
    if (res.destroyed) return;
    const status = e.statusCode || 500;
    console.error(`[${new Date().toISOString()}] ${req.method} ${url?.pathname || req.url} -> ${status}: ${e.message}`);
    if (!res.headersSent) {
      sendJson(res, status, status >= 500
        ? { error: '服务暂时不可用，请稍后重试。', code: 'INTERNAL_ERROR' }
        : { error: e.message, code: e.apiCode, detail: e.detail });
    } else {
      res.destroy();
    }
  }
});

server.on('error', (e) => {
  console.error(`FaceFit 启动失败：${e.message}`);
  process.exitCode = 1;
});

server.listen(config.port, () => {
  // 端口绑定成功后才恢复队列，避免重复启动时误标正在运行的任务。
  markInterruptedGenerations();
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : config.port;
  console.log(`FaceFit 已启动： http://localhost:${port}`);
  console.log(`文本模型：${config.textModel}`);
  console.log(`图像编辑：${config.editModel}（兜底：${config.fallbackImageModel || '未启用'}）`);
  if (!config.apiKey) console.warn('⚠️ 未检测到 SF_API_KEY，大模型相关接口将返回错误或走本地规则兜底');
});
