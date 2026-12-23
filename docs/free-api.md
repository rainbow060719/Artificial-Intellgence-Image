# 免费 API 选型与成本方案

> 调研时间：2026-12-19。价格/免费额度以各平台实时页面为准；本文件只做课程设计选型参考，不构成商业采购建议。
> 结论先行：**“分析/推荐”可以做到接近零成本；“保留本人脸的换发型效果图”没有可靠的免费 API。**

## 1. 结论

1. **最省钱的完整流程**：本地 CV + 免费文本模型（硅基流动 `THUDM/GLM-Z1-9B-0414`）+ 付费图像编辑（`Qwen/Qwen-Image-Edit-2509`，¥0.30/张），约 **¥0.30/次**；推荐质量会比“看照片”的多模态模型弱一些。
2. **分析/推荐完全免费**：智谱 `GLM-4V-Flash` 是免费图像理解模型，可做脸型交叉校验/描述；但它不是图像编辑模型，不能生成“本人换发型”的效果图。要用它，需要改 `SF_API_BASE`、模型 ID，并让 `recommend.js` 的多模态判断识别 `4V` 模型。
3. **免费文生图只能做参考图**：硅基流动 `Kwai-Kolors/Kolors`、智谱 `CogView-3-Flash` 都是文生图，画不出本人脸；拿它当“效果图”会误导用户，不建议。
4. **免费额度平台适合试错，不适合答辩现场/高并发**：OpenRouter 免费视觉模型、Cloudflare Workers AI 每日 10k Neurons、ModelScope API-Inference 都有速率/额度/实名限制，且模型可能下架。
5. **如果必须零成本生成效果图**：只能本地部署开源图像编辑模型（Qwen-Image-Edit / FLUX.1 Kontext 等），成本从“API 费”变成“GPU 显存/电费”，不属于免费 API。

## 2. 已核实的免费/低价选项

### 2.1 硅基流动 SiliconFlow

来源：[价格页](https://www.siliconflow.cn/pricing)（页面实时展示，2026-12-19 抓取）。

| 能力 | 模型 | 价格 | 是否适合本项目 |
|---|---|---|---|
| 文本对话 | `THUDM/GLM-Z1-9B-0414` | **免费** | 可做“只看指标”的推荐；没有视觉能力 |
| 文生图 | `Kwai-Kolors/Kolors` | **免费** | 只能生成参考图，不能保留本人脸 |
| OCR/文档 | `PaddlePaddle/PaddleOCR-VL-1.5` | **免费** | 与人脸无关；社区反馈它不适合做通用视觉判断 |
| 多模态理解 | `Qwen/Qwen3-VL-32B-Instruct` | 按 token 计费 | 当前推荐模型，能同时看照片和指标 |
| 多模态理解 | `Qwen/Qwen3-VL-8B-Instruct` | 按 token 计费 | 当前交叉校验模型 |
| 图像编辑 | `Qwen/Qwen-Image-Edit-2509` | **¥0.30/张** | 当前效果图模型，保留本人脸 |
| 图像编辑 | `Qwen/Qwen-Image-Edit` | **¥0.30/张** | 备用编辑模型 |

> 硅基流动的免费模型会调整；以价格页“免费”标签为准。Qwen3-VL 系列仍在价格页/模型页中，但属于付费模型。

### 2.2 智谱 BigModel

来源：[GLM-4V-Flash](https://docs.bigmodel.cn/cn/guide/models/free/glm-4v-flash)、[CogView-3-Flash](https://docs.bigmodel.cn/cn/guide/models/free/cogview-3-flash)、[OpenAI 兼容说明](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction)、[图像生成 API](https://docs.bigmodel.cn/api-reference/模型-api/图像生成)。

| 能力 | 模型 | 价格 | 说明 |
|---|---|---|---|
| 图像理解 | `glm-4v-flash` | **免费** | 支持图片理解/问答/推理；可做脸型交叉校验或描述 |
| 文生图 | `cogview-3-flash` | **免费** | 支持 1024×1024 等多种分辨率；文生图，不是图像编辑 |
| 图像生成 | `glm-image` / `cogview-4` | 付费 | 质量更高，但仍不是“保留本人脸”的编辑接口 |
| OpenAI 兼容 | `https://open.bigmodel.cn/api/paas/v4/` | — | `/chat/completions` 兼容；`/images/generations` 返回 `data[0].url` |

**接入注意**：

- 智谱的 `/images/generations` 返回 `{ created, data: [{ url }] }`，而项目 `siliconflow.js` 目前读 `data.images[0].url`，需要加一行兼容：
  ```js
  const url = data?.images?.[0]?.url || data?.data?.[0]?.url;
  ```
- `recommend.js` 用 `/VL|Omni/i` 判断多模态；`glm-4v-flash` 不匹配。需要加 `SF_TEXT_MULTIMODAL` 配置或把 `4V` 加入正则。
- `cogview-3-flash` 不接受输入图，不能用于 `/api/generate` 的“换发型”；只适合生成参考图。
- 智谱需要注册/实名/额度规则，按平台要求执行。

### 2.3 OpenRouter 免费模型

来源：[OpenRouter Models API](https://openrouter.ai/api/v1/models)（2026-12-19 拉取）。筛选 `pricing.prompt=0 && pricing.completion=0` 且支持图片输入：

| 模型 ID | 输入 | 输出 | 备注 |
|---|---|---|---|
| `nvidia/nemotron-3.5-super-vl:free` | text/image/video | text | 100 万上下文，适合做视觉判断 |
| `google/gemma-4-31b-it:free` | image/text/video | text | 26 万上下文 |
| `google/gemma-4-26b-a4b-it:free` | image/text/video | text | 26 万上下文 |
| `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | text/audio/image/video | text | 全模态 |
| `openrouter/free` | text/image | text | 路由到免费模型 |

- **没有** 免费且输出图片的模型（`output_modalities` 含 image 的免费模型数量为 0）。
- 免费模型有速率限制、排队、随时下架；不适合答辩现场作为唯一依赖。
- 需要 OpenRouter Key；隐私政策/数据使用需自行确认。

### 2.4 Cloudflare Workers AI

来源：[Workers AI Pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)（页面更新于 2026-12-14）。

- 免费额度：**10,000 Neurons/天**，每天 00:00 UTC 重置；超出后需 Workers Paid（$0.011/1,000 Neurons）。
- 有文本/视觉/图像生成模型；具体模型和单价按页面实时展示。
- 适合做实验/低流量；需要 Cloudflare 账号、Workers AI 绑定；图像编辑能力要以模型页为准，不能假设有“保留本人脸”的编辑模型。

### 2.5 ModelScope 魔搭 API-Inference

来源：[API-Inference 介绍](https://modelscope.cn/docs/model-service/API-Inference/intro)、[使用限制](https://modelscope.cn/docs/model-service/API-Inference/limits)。

- 面向注册用户**免费**提供，但需要绑定阿里云账号并完成实名认证。
- 支持 LLM、MLLM、AIGC 文生图等；并发会根据平台压力动态限流，原则上保障单并发。
- 可用“魔粒”兑换调用次数（轻量 0.5 / 主流 1 / 旗舰 2 魔粒/次）。
- 适合课程实验；不适合需要 SLA 的线上服务。

## 3. 三种可落地的配置

### 方案 A：零代码改动的“免费推荐 + 付费效果图”（推荐先用这个）

```dotenv
SF_API_BASE=https://api.siliconflow.cn/v1
SF_API_KEY=你的硅基流动Key
SF_TEXT_MODEL=THUDM/GLM-Z1-9B-0414
SF_USE_VISION_CHECK=0
SF_EDIT_MODEL=Qwen/Qwen-Image-Edit-2509
```

- 推荐：免费，但模型只看指标，不看照片；理由会更“模板化”。
- 交叉校验：关闭，省一次调用。
- 效果图：仍为 ¥0.30/张；这是目前最稳的“本人换发型”。
- 成本：约 **¥0.30/次**（不含失败重试）。

### 方案 B：免费视觉 + 免费文本 + 免费参考图（需要改代码）

```dotenv
SF_API_BASE=https://open.bigmodel.cn/api/paas/v4
SF_API_KEY=你的智谱Key
SF_TEXT_MODEL=glm-4v-flash
SF_VISION_MODEL=glm-4v-flash
SF_USE_VISION_CHECK=1
SF_EDIT_MODEL=cogview-3-flash
```

需要改：

1. `recommend.js` 的多模态判断加入 `4V` 或增加 `SF_TEXT_MULTIMODAL=1`；
2. `siliconflow.js` 兼容 `data[0].url`；
3. `/api/generate` 如果走 CogView，只能返回“参考图”，不能保留本人脸；产品上必须标注“AI 参考图，非本人效果”。

适合“零预算演示推荐”，不适合承诺效果图。

### 方案 C：本地开源图像编辑（无 API 费，有 GPU 成本）

- 部署 Qwen-Image-Edit、FLUX.1 Kontext 等开源模型；
- 优点：数据不出本机、无按张计费；
- 缺点：需要 GPU（显存/部署/运维），课程设计环境通常不具备；
- 适合作为“隐私敏感/长期使用”的后续方案。

## 4. 成本测算

以项目 README 的估算口径（单次完整流程）：

| 项目 | 模型 | 估算 |
|---|---|---|
| 推荐 | Qwen3-VL-32B-Instruct | ≈¥0.01/次 |
| 交叉校验 | Qwen3-VL-8B-Instruct | ≈¥0.001/次 |
| 效果图 | Qwen-Image-Edit-2509 | ¥0.30/张 |
| **合计** | — | **≈¥0.311/次** |

免费模式：

| 模式 | 推荐 | 校验 | 效果图 | 合计 |
|---|---|---|---|---|
| A 免费推荐 + 付费图 | ¥0 | ¥0 | ¥0.30 | **≈¥0.30/次** |
| B 全免费（参考图） | ¥0 | ¥0 | ¥0 | **¥0**，但不是本人效果图 |
| 本地编辑 | 本地 | 本地 | GPU 成本 | 无 API 费 |

> 以上是估算，不是实测账单；token 数、重试次数、失败率都会影响实际成本。答辩时建议说“按当前模型价格估算约 0.3 元/次，实际以账单为准”。

## 5. 风险与建议

| 风险 | 建议 |
|---|---|
| 免费模型下架/限流 | 不要把免费模型作为答辩唯一依赖；保留付费 Key/本地规则兜底 |
| 免费视觉质量不稳 | 用 50–100 张标注样本做脸型准确率对比；设置超时/重试 |
| 免费文生图冒充效果图 | 产品文案明确“参考图”，不要放进“本人效果图”位置 |
| 隐私 | 免费平台可能用数据改进服务；上传前告知用户，避免敏感照片 |
| 价格变动 | 报告写“以实时价格为准”；成本测算保留公式 |
| 实名/额度 | 智谱/ModelScope 需实名；提前注册并测试额度 |

## 6. 给课程设计的建议

- **答辩演示**：用付费 Qwen-Image-Edit 保证效果图质量；推荐模型可以切免费 GLM-Z1 省成本。
- **报告/答辩口径**：诚实说明“分析可免费，效果图没有可靠的免费方案；免费文生图只能做参考图”。
- **代码层面**：不要为了免费而把文生图接到 `/api/generate` 的“本人效果图”位置；可以新增“参考图”字段/接口，明确区分。
- **后续**：如果学校有 GPU 服务器，本地部署 Qwen-Image-Edit，既省 API 费又利于隐私。

## 7. 参考链接

- 硅基流动价格：https://www.siliconflow.cn/pricing
- 智谱 GLM-4V-Flash：https://docs.bigmodel.cn/cn/guide/models/free/glm-4v-flash
- 智谱 CogView-3-Flash：https://docs.bigmodel.cn/cn/guide/models/free/cogview-3-flash
- 智谱 OpenAI 兼容：https://docs.bigmodel.cn/cn/guide/develop/openai/introduction
- 智谱图像生成 API：https://docs.bigmodel.cn/api-reference/模型-api/图像生成
- OpenRouter 模型列表：https://openrouter.ai/api/v1/models
- Cloudflare Workers AI 价格：https://developers.cloudflare.com/workers-ai/platform/pricing/
- ModelScope API-Inference：https://modelscope.cn/docs/model-service/API-Inference/intro
- ModelScope 使用限制：https://modelscope.cn/docs/model-service/API-Inference/limits
