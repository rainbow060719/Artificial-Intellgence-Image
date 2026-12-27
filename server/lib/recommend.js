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

// 对应发型库的 avoid 标签，给出可操作的调整建议，避免把同一条理由重复列出。
const cautions = {
  'side-part-textured': '如果想减弱纵向线条，可以降低顶部蓬松度。',
  'textured-perm-short': '两侧卷度过大可能突出颧骨，建议收窄鬓角。',
  'long-layered-side': '让层次从下颌以下开始，避开脸颊最宽处。',
  'air-bangs-medium': '刘海可留出缝隙，减少对额头的遮挡。',
  'curtain-bangs': '可以在两颊增加弧度，避免刘海贴脸直落。',
  'slick-back': '全部向后梳会露出完整轮廓，可以试试侧分。',
  bob: '避免发尾正好落在下颌最宽处。',
  'long-wave': '让卷度从颧骨附近开始，减少直线下垂感。',
  'short-pixie': '可以保留鬓角和斜刘海，让脸侧过渡更柔和。',
  'high-volume-top': '顶部过于蓬松时，额头和下巴的宽度差会更明显。',
};

/** 本地规则兜底：按脸型 + 性别匹配发型库 */
export function fallbackRecommend({ shape, gender }) {
  const suit = HAIRSTYLES.filter((h) => h.suit.includes(shape.type) && matchesGender(h, gender));
  const avoid = HAIRSTYLES.filter((h) => h.avoid.includes(shape.type) && matchesGender(h, gender));
  // 未指定时优先展示不同风格，避免被库文件的排列顺序左右。
  const picks = gender ? suit : [...new Set([
    ...['unisex', 'female', 'male'].map((key) => suit.find((h) => h.gender === key)).filter(Boolean),
    ...suit,
  ])];
  return {
    description: `${shape.name}的特点是${shape.desc}。`,
    recommendations: picks.slice(0, 3).map((h) => ({
      name: h.name,
      reason: `${h.desc}。`,
      prompt: h.prompt,
      styling: h.styling,
      id: h.id,
    })),
    avoid: avoid.slice(0, 2).map((h) => ({
      name: h.name,
      reason: cautions[h.id] || '建议先比较两侧和顶部的长度，再确定轮廓。',
    })),
    source: 'fallback',
  };
}

/** 校验并规范化模型输出，字段缺失时用发型库补齐；指定性别时拦截异性化推荐 */
function normalize(raw, shape, gender) {
  const byName = new Map(HAIRSTYLES.map((h) => [h.name, h]));
  const recs = Array.isArray(raw.recommendations) ? raw.recommendations : [];
  const names = new Set();
  const cleaned = recs
    .filter((r) => r && typeof r.name === 'string' && r.name.trim())
    .map((r) => {
      const name = r.name.trim();
      if (name.length > 80 || names.has(name)) return null;
      const hit = byName.get(name);
      // 命中发型库但性别不符时丢弃，避免模型无视性别约束
      if (gender && hit && !matchesGender(hit, gender)) return null;
      names.add(name);
      return {
        name,
        reason: String(r.reason || '').trim() || (hit ? hit.desc : ''),
        styling: String(r.styling || '').trim() || (hit ? hit.styling : '保持发根蓬松，定期修剪'),
        id: hit ? hit.id : null,
        // 供生成效果图使用的发型描述；模型没给就查库，再没有就用名称
        prompt: hit ? hit.prompt : r.name.trim(),
      };
    })
    .filter(Boolean).slice(0, 3);

  const avoid = (Array.isArray(raw.avoid) ? raw.avoid : [])
    .filter((a) => a && typeof a.name === 'string')
    .slice(0, 2)
    .map((a) => ({ name: a.name.trim(), reason: String(a.reason || '').trim() }))
    .filter((a) => {
      const hit = byName.get(a.name);
      return !(gender && hit && !matchesGender(hit, gender));
    });

  const fb = fallbackRecommend({ shape, gender });
  if (cleaned.length < 3) {
    // 数量不足时用发型库补齐，避免前端出现空卡片
    for (const r of fb.recommendations) {
      if (cleaned.length >= 3) break;
      if (!cleaned.some((c) => c.name === r.name)) cleaned.push(r);
    }
  }
  return {
    description: String(raw.description || '').trim() || fb.description,
    recommendations: cleaned,
    avoid: (avoid.length ? avoid : fb.avoid).filter((a) => !cleaned.some((r) => r.name === a.name)),
  };
}

/** 可选：多模态模型独立判脸型，用于与几何算法交叉校验 */
export async function visionCrossCheck(imageDataUrl, signal) {
  const { content } = await chatCompletion({
    model: config.visionModel,
    messages: [
      { role: 'system', content: VISION_CHECK_SYSTEM },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: imageDataUrl } }, { type: 'text', text: buildVisionUserPrompt() }] },
    ],
    signal,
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
export async function recommend({ metrics, shape, score, imageDataUrl, gender, signal }) {
  let crossCheck = null;
  if (config.useVisionCheck && imageDataUrl) {
    try {
      crossCheck = await visionCrossCheck(imageDataUrl, signal);
    } catch (e) {
      signal?.throwIfAborted();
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
      signal,
      maxTokens: 2400, // 推理类模型会占用大量 reasoning tokens，留足余量避免 JSON 被截断
      temperature: 0.4,
    });
    const parsed = parseJsonFromText(content);
    return { ...normalize(parsed, shape, gender), source: 'llm', model, usage, crossCheck };
  } catch (e) {
    signal?.throwIfAborted();
    // 大模型不可用时，本地规则按脸型 + 性别兜底，不影响主流程
    return { ...fallbackRecommend({ shape, gender }), source: 'fallback', llmError: e.message, crossCheck };
  }
}
