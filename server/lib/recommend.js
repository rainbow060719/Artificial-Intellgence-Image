/**
 * 发型推荐服务。
 *
 * 主路径：调用文本大模型生成结构化推荐（名称 + 理由 + 打理要点）。
 * 兜底路径：大模型不可用时，按脸型从本地发型库做规则匹配，保证功能不中断。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, ROOT } from '../config.js';
import { chatCompletion, parseJsonFromText } from './siliconflow.js';
import { RECOMMEND_SYSTEM, buildRecommendUserPrompt, VISION_CHECK_SYSTEM, buildVisionUserPrompt } from './prompts.js';

export const HAIRSTYLES = JSON.parse(readFileSync(join(ROOT, 'data', 'hairstyles.json'), 'utf8'));

/** 性别匹配：未指定性别不筛选；unisex 与缺失标签的发型对任何性别可用 */
function matchesGender(hairstyle, gender) {
  if (!gender) return true;
  return !hairstyle.gender || hairstyle.gender === 'unisex' || hairstyle.gender === gender;
}

/** 本地规则兜底：按脸型 + 性别匹配发型库 */
export function fallbackRecommend({ shape, gender }) {
  const suit = HAIRSTYLES.filter((h) => h.suit.includes(shape.type) && matchesGender(h, gender));
  // 同性别候选不足 3 条时放宽为不限性别，保证兜底仍有输出
  const suitAll = suit.length >= 3 ? suit : HAIRSTYLES.filter((h) => h.suit.includes(shape.type));
  const avoid = HAIRSTYLES.filter((h) => h.avoid.includes(shape.type) && matchesGender(h, gender));
  const avoidAll = avoid.length >= 2 ? avoid : HAIRSTYLES.filter((h) => h.avoid.includes(shape.type));
  return {
    description: `根据几何指标判定为${shape.name}，${shape.desc}。`,
    recommendations: suitAll.slice(0, 3).map((h) => ({
      name: h.name,
      reason: `${shape.name}${h.desc}。`,
      styling: h.styling,
      id: h.id,
    })),
    avoid: avoidAll.slice(0, 2).map((h) => ({
      name: h.name,
      reason: `该发型容易放大${shape.name}的短板（${h.desc}）。`,
    })),
    source: 'fallback',
  };
}

/** 校验并规范化模型输出，字段缺失时用发型库补齐；指定性别时拦截异性化推荐 */
function normalize(raw, shape, gender) {
  const byName = new Map(HAIRSTYLES.map((h) => [h.name, h]));
  const recs = Array.isArray(raw.recommendations) ? raw.recommendations : [];
  const cleaned = recs
    .filter((r) => r && typeof r.name === 'string' && r.name.trim())
    .slice(0, 3)
    .map((r) => {
      const hit = byName.get(r.name.trim());
      // 命中发型库但性别不符时丢弃，避免模型无视性别约束
      if (gender && hit && !matchesGender(hit, gender)) return null;
      return {
        name: r.name.trim(),
        reason: String(r.reason || '').trim() || (hit ? hit.desc : ''),
        styling: String(r.styling || '').trim() || (hit ? hit.styling : '保持发根蓬松，定期修剪'),
        id: hit ? hit.id : null,
        // 供生成效果图使用的发型描述；模型没给就查库，再没有就用名称
        prompt: hit ? hit.prompt : r.name.trim(),
      };
    })
    .filter(Boolean);

  const avoid = (Array.isArray(raw.avoid) ? raw.avoid : [])
    .filter((a) => a && typeof a.name === 'string')
    .slice(0, 2)
    .map((a) => ({ name: a.name.trim(), reason: String(a.reason || '').trim() }))
    .filter((a) => {
      const hit = byName.get(a.name);
      return !(gender && hit && !matchesGender(hit, gender));
    });

  if (cleaned.length < 3) {
    // 数量不足时用发型库补齐，避免前端出现空卡片
    const fb = fallbackRecommend({ shape, gender });
    for (const r of fb.recommendations) {
      if (cleaned.length >= 3) break;
      if (!cleaned.some((c) => c.name === r.name)) cleaned.push({ ...r, prompt: HAIRSTYLES.find((h) => h.id === r.id)?.prompt || r.name });
    }
  }
  return {
    description: String(raw.description || '').trim() || fallbackRecommend({ shape, gender }).description,
    recommendations: cleaned,
    avoid: avoid.length ? avoid : fallbackRecommend({ shape, gender }).avoid,
  };
}

/** 可选：多模态模型独立判脸型，用于与几何算法交叉校验 */
export async function visionCrossCheck(imageDataUrl) {
  const { content } = await chatCompletion({
    model: config.visionModel,
    messages: [
      { role: 'system', content: VISION_CHECK_SYSTEM },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: imageDataUrl } }, { type: 'text', text: buildVisionUserPrompt() }] },
    ],
    maxTokens: 300,
    temperature: 0.2,
  });
  const parsed = parseJsonFromText(content);
  return { faceType: parsed.faceType, reason: parsed.reason, model: config.visionModel };
}

/**
 * 生成发型推荐。
 * @param gender 'male' | 'female' | ''（空表示未指定，交给模型按照片判断）
 * @returns {{description:string, recommendations:Array, avoid:Array, source:'llm'|'fallback', llmError?:string}}
 */
export async function recommend({ metrics, shape, score, imageDataUrl, gender }) {
  let crossCheck = null;
  if (config.useVisionCheck && imageDataUrl) {
    try {
      crossCheck = await visionCrossCheck(imageDataUrl);
    } catch (e) {
      crossCheck = { error: e.message };
    }
  }

  try {
    const promptText = buildRecommendUserPrompt({ metrics, shape, score, library: HAIRSTYLES, crossCheck, gender });
    // 推荐模型是多模态时，把照片一起传过去，让它观察到指标之外的信息（发量、五官、气质）
    const isMultimodal = /VL|Omni/i.test(config.textModel);
    const userContent =
      isMultimodal && imageDataUrl
        ? [{ type: 'image_url', image_url: { url: imageDataUrl, detail: 'high' } }, { type: 'text', text: promptText }]
        : promptText;

    const { content, usage, model } = await chatCompletion({
      model: config.textModel,
      messages: [
        { role: 'system', content: RECOMMEND_SYSTEM },
        { role: 'user', content: userContent },
      ],
      maxTokens: 2400, // 推理类模型会占用大量 reasoning tokens，留足余量避免 JSON 被截断
      temperature: 0.4,
    });
    const parsed = parseJsonFromText(content);
    return { ...normalize(parsed, shape, gender), source: 'llm', model, usage, crossCheck };
  } catch (e) {
    // 大模型不可用时，本地规则按脸型 + 性别兜底，不影响主流程
    return { ...fallbackRecommend({ shape, gender }), source: 'fallback', llmError: e.message, crossCheck };
  }
}
