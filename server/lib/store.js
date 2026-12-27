/**
 * 数据存储。
 *
 * 首选：Node 22 内置的 node:sqlite（零依赖的关系型数据库）。
 * 兜底：运行环境没有 node:sqlite 时，自动降级为 JSON 文件存储，
 *       保证部署到不同 Node 版本的沙箱都能启动。
 *
 * 除了写入，模块还提供可分页、可筛选的历史查询：
 *   queryAnalyses({ faceType, source, minScore, maxScore, since, until, q, ... })
 *   queryGenerations({ status, model, analysisId, since, until, q, ... })
 *   getAnalysis(id) / getGeneration(id)
 *
 * 测试时可用 FACE_FIT_DATA_DIR 指向临时目录，避免污染开发数据库。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../config.js';
import { FACE_TYPES } from '../../shared/faceShape.js';

const DATA_DIR = process.env.FACE_FIT_DATA_DIR || join(ROOT, 'data');
mkdirSync(DATA_DIR, { recursive: true });

let db = null;
let jsonStore = null;
let flush = () => {};

try {
  // 测试/降级验证用：FACE_FIT_STORE=json 可强制走 JSON 文件存储
  if (process.env.FACE_FIT_STORE === 'json') {
    throw new Error('FACE_FIT_STORE=json，强制使用 JSON 存储');
  }
  const { DatabaseSync } = await import('node:sqlite');
  db = new DatabaseSync(join(DATA_DIR, 'facefit.db'));
  db.exec(`
  PRAGMA journal_mode = WAL;

  -- 脸型分析记录
  CREATE TABLE IF NOT EXISTS analyses (
    id            TEXT PRIMARY KEY,
    created_at    INTEGER NOT NULL,
    face_type     TEXT NOT NULL,          -- oval/round/square/long/heart/diamond
    confidence    REAL,
    total_score   INTEGER,
    metrics_json  TEXT NOT NULL,          -- 几何指标
    shape_json    TEXT NOT NULL,          -- 分类结果
    score_json    TEXT NOT NULL,          -- 评分明细
    recommend_json TEXT,                  -- 大模型推荐结果
    recommend_src TEXT                    -- llm / fallback
  );

  -- 效果图生成记录
  CREATE TABLE IF NOT EXISTS generations (
    id             TEXT PRIMARY KEY,
    analysis_id    TEXT,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER,
    hairstyle_name TEXT NOT NULL,
    hairstyle_prompt TEXT,
    status         TEXT NOT NULL,         -- queued/running/done/failed
    model          TEXT,
    image_path     TEXT,
    note           TEXT,
    error          TEXT,
    FOREIGN KEY (analysis_id) REFERENCES analyses(id)
  );

  -- 历史查询会按时间、脸型、状态过滤，补上索引避免全表扫描
  CREATE INDEX IF NOT EXISTS idx_analyses_created_at ON analyses(created_at);
  CREATE INDEX IF NOT EXISTS idx_analyses_face_type ON analyses(face_type);
  CREATE INDEX IF NOT EXISTS idx_generations_created_at ON generations(created_at);
  CREATE INDEX IF NOT EXISTS idx_generations_status ON generations(status);
  CREATE INDEX IF NOT EXISTS idx_generations_analysis_id ON generations(analysis_id);
  `);
  if (!db.prepare('PRAGMA table_info(generations)').all().some((col) => col.name === 'updated_at')) {
    db.exec('ALTER TABLE generations ADD COLUMN updated_at INTEGER');
  }
} catch (e) {
  if (process.env.FACE_FIT_STORE !== 'json' && e.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw e;
  // 没有 node:sqlite：用 JSON 文件模拟同样的接口
  const file = join(DATA_DIR, 'facefit.json');
  jsonStore = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { analyses: [], generations: [] };
  jsonStore.analyses ||= [];
  jsonStore.generations ||= [];
  flush = () => {
    writeFileSync(file + '.tmp', JSON.stringify(jsonStore), 'utf8');
    renameSync(file + '.tmp', file);
  };
  console.warn(`[store] node:sqlite 不可用（${e.message}），已降级为 JSON 文件存储`);
}

function round(value, digits = 3) {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function toIso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function faceTypeName(type) {
  return FACE_TYPES[type]?.name || type || '';
}

function normalizeQuery(filters = {}) {
  const minScore = filters.minScore === undefined || filters.minScore === null || filters.minScore === ''
    ? null
    : Number(filters.minScore);
  const maxScore = filters.maxScore === undefined || filters.maxScore === null || filters.maxScore === ''
    ? null
    : Number(filters.maxScore);
  const since = filters.since === undefined || filters.since === null || filters.since === ''
    ? null
    : Number(filters.since);
  const until = filters.until === undefined || filters.until === null || filters.until === ''
    ? null
    : Number(filters.until);

  return {
    faceType: typeof filters.faceType === 'string' && filters.faceType.trim() ? filters.faceType.trim() : null,
    source: typeof filters.source === 'string' && filters.source.trim() ? filters.source.trim() : null,
    status: typeof filters.status === 'string' && filters.status.trim() ? filters.status.trim() : null,
    model: typeof filters.model === 'string' && filters.model.trim() ? filters.model.trim() : null,
    analysisId: typeof filters.analysisId === 'string' && filters.analysisId.trim() ? filters.analysisId.trim() : null,
    q: typeof filters.q === 'string' && filters.q.trim() ? filters.q.trim() : null,
    minScore: Number.isFinite(minScore) ? minScore : null,
    maxScore: Number.isFinite(maxScore) ? maxScore : null,
    since: Number.isFinite(since) ? since : null,
    until: Number.isFinite(until) ? until : null,
    order: filters.order === 'asc' ? 'asc' : 'desc',
    limit: clampInt(filters.limit, 20, 1, 100),
    offset: clampInt(filters.offset, 0, 0, 1_000_000),
    detail: Boolean(filters.detail),
  };
}

function mapAnalysis(row, detail = false) {
  const base = {
    id: row.id,
    createdAt: toIso(row.created_at),
    createdAtMs: row.created_at,
    faceType: row.face_type,
    faceTypeName: faceTypeName(row.face_type),
    confidence: row.confidence === null || row.confidence === undefined ? null : round(Number(row.confidence), 2),
    totalScore: row.total_score,
    recommendSrc: row.recommend_src,
  };
  if (detail) {
    base.metrics = parseJson(row.metrics_json);
    base.shape = parseJson(row.shape_json);
    base.score = parseJson(row.score_json);
    base.recommendation = parseJson(row.recommend_json);
  }
  return base;
}

function mapGeneration(row, detail = false) {
  const base = {
    id: row.id,
    analysisId: row.analysis_id,
    createdAt: toIso(row.created_at),
    createdAtMs: row.created_at,
    updatedAt: toIso(row.updated_at ?? row.created_at),
    hairstyleName: row.hairstyle_name,
    status: row.status,
    model: row.model,
    imageUrl: row.image_path,
    note: row.note,
    error: row.error,
  };
  if (detail) base.hairstylePrompt = row.hairstyle_prompt;
  return base;
}

// ---------------------------------------------------------------- 写入
export function saveAnalysis({ id, faceType, confidence, totalScore, metrics, shape, score, recommend, recommendSrc }) {
  const record = {
    id,
    created_at: Date.now(),
    face_type: faceType,
    confidence: confidence ?? null,
    total_score: totalScore ?? null,
    metrics_json: JSON.stringify(metrics),
    shape_json: JSON.stringify(shape),
    score_json: JSON.stringify(score),
    recommend_json: recommend ? JSON.stringify(recommend) : null,
    recommend_src: recommendSrc ?? null,
  };
  if (db) {
    db.prepare(
      `INSERT INTO analyses (id, created_at, face_type, confidence, total_score, metrics_json, shape_json, score_json, recommend_json, recommend_src)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      record.id,
      record.created_at,
      record.face_type,
      record.confidence,
      record.total_score,
      record.metrics_json,
      record.shape_json,
      record.score_json,
      record.recommend_json,
      record.recommend_src,
    );
  } else {
    jsonStore.analyses.push(record);
    flush();
  }
}

export function saveGeneration(job) {
  const record = {
    id: job.id,
    analysis_id: job.analysisId,
    created_at: job.createdAt,
    updated_at: job.updatedAt,
    hairstyle_name: job.hairstyleName,
    hairstyle_prompt: job.hairstylePrompt,
    status: job.status,
    model: job.model,
    image_path: job.imageUrl,
    note: job.note,
    error: job.error,
  };
  if (db) {
    db.prepare(
      `INSERT INTO generations (id, analysis_id, created_at, updated_at, hairstyle_name, hairstyle_prompt, status, model, image_path, note, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status, model=excluded.model,
         image_path=excluded.image_path, note=excluded.note, error=excluded.error, updated_at=excluded.updated_at`,
    ).run(
      record.id,
      record.analysis_id,
      record.created_at,
      record.updated_at,
      record.hairstyle_name,
      record.hairstyle_prompt,
      record.status,
      record.model,
      record.image_path,
      record.note,
      record.error,
    );
  } else {
    const idx = jsonStore.generations.findIndex((g) => g.id === record.id);
    if (idx >= 0) jsonStore.generations[idx] = record;
    else jsonStore.generations.push(record);
    flush();
  }
}

// 单进程队列不保存原图，重启后无法继续未完成的任务。
export function markInterruptedGenerations() {
  const error = '服务已重启，请重新选择照片后再试。';
  if (db) {
    db.prepare("UPDATE generations SET status='failed', error=?, updated_at=? WHERE status IN ('queued','running')").run(error, Date.now());
    return;
  }
  const pending = jsonStore.generations.filter((row) => ['queued', 'running'].includes(row.status));
  for (const row of pending) Object.assign(row, { status: 'failed', error, updated_at: Date.now() });
  if (pending.length) flush();
}

// ---------------------------------------------------------------- 查询
export function queryAnalyses(filters = {}) {
  const f = normalizeQuery(filters);
  if (db) {
    const where = [];
    const params = [];
    if (f.faceType) {
      where.push('face_type = ?');
      params.push(f.faceType);
    }
    if (f.source) {
      where.push('recommend_src = ?');
      params.push(f.source);
    }
    if (f.minScore !== null) {
      where.push('total_score >= ?');
      params.push(f.minScore);
    }
    if (f.maxScore !== null) {
      where.push('total_score <= ?');
      params.push(f.maxScore);
    }
    if (f.since !== null) {
      where.push('created_at >= ?');
      params.push(f.since);
    }
    if (f.until !== null) {
      where.push('created_at <= ?');
      params.push(f.until);
    }
    if (f.q) {
      const like = `%${f.q}%`;
      where.push('(id LIKE ? OR face_type LIKE ? OR recommend_src LIKE ? OR recommend_json LIKE ?)');
      params.push(like, like, like, like);
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM analyses${whereSql}`).get(...params).n;
    const columns = f.detail
      ? '*'
      : 'id, created_at, face_type, confidence, total_score, recommend_src';
    const rows = db
      .prepare(`SELECT ${columns} FROM analyses${whereSql} ORDER BY created_at ${f.order.toUpperCase()}, rowid ${f.order.toUpperCase()} LIMIT ? OFFSET ?`)
      .all(...params, f.limit, f.offset);
    return {
      items: rows.map((row) => mapAnalysis(row, f.detail)),
      total,
      limit: f.limit,
      offset: f.offset,
      hasMore: f.offset + rows.length < total,
    };
  }

  const match = (row) => {
    if (f.faceType && row.face_type !== f.faceType) return false;
    if (f.source && row.recommend_src !== f.source) return false;
    if (f.minScore !== null && Number(row.total_score) < f.minScore) return false;
    if (f.maxScore !== null && Number(row.total_score) > f.maxScore) return false;
    if (f.since !== null && row.created_at < f.since) return false;
    if (f.until !== null && row.created_at > f.until) return false;
    if (f.q) {
      const hay = `${row.id} ${row.face_type} ${row.recommend_src || ''} ${row.recommend_json || ''}`.toLowerCase();
      if (!hay.includes(f.q.toLowerCase())) return false;
    }
    return true;
  };
  const rows = jsonStore.analyses.filter(match);
  rows.sort((a, b) => (f.order === 'asc' ? a.created_at - b.created_at : b.created_at - a.created_at));
  const items = rows.slice(f.offset, f.offset + f.limit).map((row) => mapAnalysis(row, f.detail));
  return { items, total: rows.length, limit: f.limit, offset: f.offset, hasMore: f.offset + items.length < rows.length };
}

export function queryGenerations(filters = {}) {
  const f = normalizeQuery(filters);
  if (db) {
    const where = [];
    const params = [];
    if (f.status) {
      where.push('status = ?');
      params.push(f.status);
    }
    if (f.model) {
      where.push('model LIKE ?');
      params.push(`%${f.model}%`);
    }
    if (f.analysisId) {
      where.push('analysis_id = ?');
      params.push(f.analysisId);
    }
    if (f.since !== null) {
      where.push('created_at >= ?');
      params.push(f.since);
    }
    if (f.until !== null) {
      where.push('created_at <= ?');
      params.push(f.until);
    }
    if (f.q) {
      const like = `%${f.q}%`;
      where.push('(id LIKE ? OR analysis_id LIKE ? OR hairstyle_name LIKE ? OR model LIKE ? OR status LIKE ?)');
      params.push(like, like, like, like, like);
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const total = db.prepare(`SELECT COUNT(*) AS n FROM generations${whereSql}`).get(...params).n;
    const columns = f.detail
      ? '*'
      : 'id, analysis_id, created_at, updated_at, hairstyle_name, status, model, image_path, note, error';
    const rows = db
      .prepare(`SELECT ${columns} FROM generations${whereSql} ORDER BY created_at ${f.order.toUpperCase()}, rowid ${f.order.toUpperCase()} LIMIT ? OFFSET ?`)
      .all(...params, f.limit, f.offset);
    return {
      items: rows.map((row) => mapGeneration(row, f.detail)),
      total,
      limit: f.limit,
      offset: f.offset,
      hasMore: f.offset + rows.length < total,
    };
  }

  const match = (row) => {
    if (f.status && row.status !== f.status) return false;
    if (f.model && !String(row.model || '').toLowerCase().includes(f.model.toLowerCase())) return false;
    if (f.analysisId && row.analysis_id !== f.analysisId) return false;
    if (f.since !== null && row.created_at < f.since) return false;
    if (f.until !== null && row.created_at > f.until) return false;
    if (f.q) {
      const hay = `${row.id} ${row.analysis_id || ''} ${row.hairstyle_name || ''} ${row.model || ''} ${row.status || ''}`.toLowerCase();
      if (!hay.includes(f.q.toLowerCase())) return false;
    }
    return true;
  };
  const rows = jsonStore.generations.filter(match);
  rows.sort((a, b) => (f.order === 'asc' ? a.created_at - b.created_at : b.created_at - a.created_at));
  const items = rows.slice(f.offset, f.offset + f.limit).map((row) => mapGeneration(row, f.detail));
  return { items, total: rows.length, limit: f.limit, offset: f.offset, hasMore: f.offset + items.length < rows.length };
}

export function getAnalysis(id) {
  if (db) {
    const row = db.prepare('SELECT * FROM analyses WHERE id = ?').get(id);
    return row ? mapAnalysis(row, true) : null;
  }
  const row = jsonStore.analyses.find((item) => item.id === id);
  return row ? mapAnalysis(row, true) : null;
}

export function getGeneration(id) {
  if (db) {
    const row = db.prepare('SELECT * FROM generations WHERE id = ?').get(id);
    return row ? mapGeneration(row, true) : null;
  }
  const row = jsonStore.generations.find((item) => item.id === id);
  return row ? mapGeneration(row, true) : null;
}

/** 兼容旧调用：返回最近 limit 条分析摘要 */
export function listAnalyses(limit = 20) {
  return queryAnalyses({ limit }).items;
}

/** 兼容旧调用：返回最近 limit 条生成记录 */
export function listGenerations(limit = 20) {
  return queryGenerations({ limit }).items;
}

export default db;
