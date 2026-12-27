/**
 * 全局配置。全部通过环境变量注入，方便部署与切换模型。
 * 本地开发：在项目根目录建 .env（参考 .env.example），或在命令行里 export。
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// 极简 .env 读取（避免引入 dotenv 依赖）
function loadDotEnv() {
  const file = join(ROOT, '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
loadDotEnv();

function integer(name, fallback, min, max) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} 必须为 ${min} 到 ${max} 之间的整数`);
  }
  return value;
}

export const config = {
  port: integer('PORT', 5173, 0, 65535),

  // 访问口令：分析、生成、历史和效果图均需 X-Access-Code。
  // 线上公开部署时强烈建议设置，避免别人用你的链接刷掉 API 额度。
  accessCode: process.env.ACCESS_CODE || '',

  // 硅基流动 API
  apiBase: process.env.SF_API_BASE || 'https://api.siliconflow.cn/v1',
  apiKey: process.env.SF_API_KEY || '',

  // 模型选型（均可用环境变量覆盖）
  // 推荐模型：多模态大模型，同时看到照片与几何指标，推荐理由更贴合本人长相
  textModel: process.env.SF_TEXT_MODEL || 'Qwen/Qwen3-VL-32B-Instruct',
  // 交叉校验模型：独立判断一次脸型，与几何算法比对。故意选另一个规格，保证独立性
  visionModel: process.env.SF_VISION_MODEL || 'Qwen/Qwen3-VL-8B-Instruct',
  // 默认开启；设为 0 关闭
  useVisionCheck: process.env.SF_USE_VISION_CHECK !== '0',
  // 图像编辑模型：保留本人脸的换发型效果图，¥0.30/张
  editModel: process.env.SF_EDIT_MODEL || 'Qwen/Qwen-Image-Edit-2509',
  // 兜底生图模型：留空表示不兜底，主模型失败直接报错（当前策略）
  fallbackImageModel: process.env.SF_FALLBACK_IMAGE_MODEL || '',

  // 限流与超时
  requestTimeoutMs: integer('REQUEST_TIMEOUT_MS', 120000, 1, 3600000),
  imageTimeoutMs: integer('IMAGE_TIMEOUT_MS', 240000, 1, 3600000),
  maxRetry: integer('MAX_RETRY', 2, 0, 8),
  imageConcurrency: integer('IMAGE_CONCURRENCY', 1, 1, 16),
  imageMinIntervalMs: integer('IMAGE_MIN_INTERVAL_MS', 3000, 0, 3600000),
  imageQueueLimit: integer('IMAGE_QUEUE_LIMIT', 8, 1, 100),
};

export function assertApiKey() {
  if (!config.apiKey) {
    const err = new Error('未配置 SF_API_KEY，请复制 .env.example 为 .env 并填入硅基流动 API Key');
    err.statusCode = 500;
    throw err;
  }
}
