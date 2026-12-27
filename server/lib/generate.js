/** 单进程生成队列。照片只保留到任务结束，状态变化主动落库。 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { config, ROOT } from '../config.js';
import { getGeneration, saveGeneration } from './store.js';
import { generateImage, downloadImage, ApiError } from './siliconflow.js';
import { buildEditPrompt } from './prompts.js';

export const UPLOAD_DIR = process.env.FACE_FIT_UPLOAD_DIR || join(ROOT, 'uploads');
await mkdir(UPLOAD_DIR, { recursive: true });

const active = new Map();
const queue = [];
let running = 0;
let lastStartAt = 0;
let wakeTimer;

export function createJob({ analysisId, imageDataUrl, hairstyleName, hairstylePrompt }) {
  if (queue.length >= config.imageQueueLimit) {
    throw Object.assign(new Error('生成队列已满，请稍后再试。'), { statusCode: 429, apiCode: 'QUEUE_FULL' });
  }
  const job = {
    id: randomUUID(),
    analysisId: analysisId || null,
    hairstyleName,
    hairstylePrompt,
    status: 'queued',
    imageUrl: null,
    model: null,
    note: null,
    error: null,
    phase: 'queued',
    progress: 0,
    queuePosition: queue.length + 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  saveGeneration(job);
  active.set(job.id, job);
  queue.push({ job, imageDataUrl });
  pump();
  return job;
}

export function getJob(id) {
  if (active.has(id)) return active.get(id);
  const stored = getGeneration(id);
  if (!stored) return null;
  return { ...stored, phase: stored.status, progress: 100 };
}

// 只有一个唤醒定时器。等待最小间隔的任务仍在队列中，不占并发名额。
function pump() {
  if (wakeTimer || !queue.length || running >= config.imageConcurrency) return;
  const wait = lastStartAt + config.imageMinIntervalMs - Date.now();
  if (wait > 0) {
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      pump();
    }, wait);
    return;
  }
  const entry = queue.shift();
  queue.forEach(({ job }, i) => { job.queuePosition = i + 1; });
  lastStartAt = Date.now();
  running++;
  runJob(entry).finally(() => {
    running--;
    pump();
  });
  pump();
}

async function runJob({ job, imageDataUrl }) {
  Object.assign(job, { status: 'running', queuePosition: null, phase: 'request', progress: 35, updatedAt: Date.now() });
  try {
    saveGeneration(job);
    const prompt = buildEditPrompt(job.hairstylePrompt);
    let model = config.editModel;
    let response;
    try {
      response = await generateImage({ model, prompt, image: imageDataUrl });
    } catch (error) {
      // 只在主模型明确不可用时切换，超时或下载失败不重复提交付费请求。
      if (![400, 404, 422].includes(error.statusCode) || !config.fallbackImageModel || config.fallbackImageModel === model) throw error;
      model = config.fallbackImageModel;
      Object.assign(job, { phase: 'retry', progress: 45, updatedAt: Date.now() });
      response = await generateImage({ model, prompt, image: imageDataUrl });
    }
    Object.assign(job, { phase: 'download', progress: 78, updatedAt: Date.now() });
    const ext = await downloadImage(response.url, join(UPLOAD_DIR, job.id));
    Object.assign(job, { status: 'done', model, imageUrl: `/uploads/${job.id}.${ext}` });
  } catch (error) {
    job.status = 'failed';
    const message = error instanceof ApiError ? error.message
      : error.name === 'TimeoutError' ? '下载超时' : '请检查服务配置或稍后重试';
    job.error = `图像编辑失败，${message}。`;
  } finally {
    Object.assign(job, { phase: job.status, progress: 100, updatedAt: Date.now() });
    try {
      saveGeneration(job);
      active.delete(job.id);
    } catch (error) {
      console.error('[generation] 保存结果失败', job.id, error.message);
      // 存储临时不可用时仍允许查询完成状态，但不永久保留在内存。
      setTimeout(() => active.delete(job.id), 600_000).unref();
    }
  }
}
