/**
 * 硅基流动 API 封装（零依赖，基于 fetch）。
 *
 * 覆盖三个能力：
 *   chatCompletion  —— /chat/completions，文本与多模态理解
 *   generateImage   —— /images/generations，文生图 / 图像编辑
 *   downloadImage   —— 把返回的临时图片 URL 落盘（URL 只有 1 小时有效期）
 *
 * 统一处理：超时、429 指数退避重试、错误信息归一化。
 */
import { writeFile, rename, rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { imageExtension, MAX_IMAGE_BYTES } from './images.js';
import { config, assertApiKey } from '../config.js';

class ApiError extends Error {
  constructor(message, statusCode = 502, detail = '') {
    super(message);
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

async function request(path, { body, timeoutMs = config.requestTimeoutMs, signal, retry = config.maxRetry } = {}) {
  assertApiKey();
  const encoded = JSON.stringify(body);
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const res = await fetch(config.apiBase + path, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: encoded,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.ok) return await res.json();
      await res.body?.cancel();
      if (attempt >= retry || (res.status !== 429 && res.status < 500)) {
        throw new ApiError(`硅基流动接口返回 ${res.status}`, res.status);
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ApiError) throw error;
      if (attempt >= retry) throw new ApiError(timeout.aborted ? '请求超时' : '无法读取模型响应', 504);
    }
    await sleep(1000 * 2 ** attempt, undefined, { signal });
  }
}

/**
 * 对话补全。messages 支持多模态内容：
 *   { role:'user', content:[{type:'image_url',image_url:{url}}, {type:'text',text}] }
 */
export async function chatCompletion({ model, messages, maxTokens = 1200, temperature = 0.4, signal }) {
  const data = await request('/chat/completions', {
    body: { model, messages, max_tokens: maxTokens, temperature }, signal,
  });
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new ApiError('模型返回内容为空', 502, JSON.stringify(data).slice(0, 300));
  }
  return { content, usage: data.usage || null, model: data.model || model };
}

/**
 * 图像生成 / 图像编辑。
 * @param {object} o
 * @param {string} o.model   模型 ID
 * @param {string} o.prompt  提示词
 * @param {string} [o.image] 输入图（data URL 或 http URL），图像编辑模型使用
 * @param {string} [o.imageSize] 输出尺寸；Qwen-Image-Edit 系列不支持此参数
 */
export async function generateImage({ model, prompt, image, imageSize, steps = 20 }) {
  const body = { model, prompt, num_inference_steps: steps };
  if (image) body.image = image;
  // Qwen-Image-Edit 系列不接受 image_size，输出尺寸跟随输入图
  if (imageSize && !/Qwen-Image-Edit/i.test(model)) body.image_size = imageSize;
  const data = await request('/images/generations', {
    body,
    timeoutMs: config.imageTimeoutMs,
    retry: 0, // 超时无法确定是否已扣费，交由用户手动重试。
  });
  const url = data?.images?.[0]?.url;
  if (!url) throw new ApiError('模型未返回图片地址', 502, JSON.stringify(data).slice(0, 300));
  return { url, timings: data.timings || null, seed: data.seed ?? null };
}

/** 限制下载时间和体积，校验格式后再把完整图片发布到 uploads。 */
export async function downloadImage(url, fileBase) {
  const target = new URL(url);
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && target.origin === new URL(config.apiBase).origin)) {
    throw new ApiError('模型返回的图片地址无效');
  }
  const res = await fetch(target, { signal: AbortSignal.timeout(config.imageTimeoutMs), redirect: 'error' });
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > MAX_IMAGE_BYTES) {
    await res.body?.cancel();
    throw new ApiError('效果图下载失败或文件过大');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_IMAGE_BYTES) throw new ApiError('效果图超过 10 MB');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  const extension = imageExtension(bytes);
  if (!extension) throw new ApiError('模型返回的图片格式无效');
  const temp = fileBase + '.tmp';
  try {
    await writeFile(temp, bytes);
    await rename(temp, fileBase + '.' + extension);
  } finally {
    await rm(temp, { force: true });
  }
  return extension;
}

/** 从模型输出里稳健地取出 JSON（模型常把 JSON 包在 ```json 代码块里） */
export function parseJsonFromText(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced ? fenced[1] : text).trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('输出中未找到 JSON');
  return JSON.parse(raw.slice(start, end + 1));
}

export { ApiError };
