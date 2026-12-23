<!-- cover -->
# 课程设计报告

## 基于多模态大模型的脸型分析与发型推荐系统

### FaceFit

| 项目 | 内容 |
|---|---|
| 课程名称 | 人工智能图像处理 |
| 学院 / 专业 | ________________________ |
| 班级 | ________________________ |
| 姓名 | ________________________ |
| 学号 | ________________________ |
| 指导教师 | ________________________ |
| 完成日期 | 2026 年 12 月 |

<!-- body -->

# 摘要

针对“不知道自己适合什么发型、理发试错成本高”的日常问题，本文设计并实现了一个基于多模态大模型的脸型分析与发型推荐系统 FaceFit。系统在浏览器端使用 MediaPipe FaceLandmarker 提取 478 个人脸关键点，通过纯几何规则计算脸长宽比、下颌/颧骨比、额头/颧骨比、下颌角、左右对称度等可解释指标，将脸型划分为鹅蛋脸、圆脸、方形脸、长脸、心形脸、菱形脸 6 类，并给出 0–100 的协调度评分与逐项评语。后端采用 Node.js 内置 HTTP 服务，零第三方依赖；把几何指标与照片交给多模态大模型生成结构化的发型推荐，模型失败时自动降级为本地发型库规则推荐；用户选定发型后，调用图像编辑模型生成“保留本人脸、只换发型”的效果图；系统还提供可筛选、可分页的历史记录查询。

本文重点完成后端、接口测试与项目文档：新增 `/api/history` 的多条件查询与单条详情接口，补齐 `/api/analyze`、`/api/generate` 的入参校验与错误码，设计 SQLite 两张表及索引，编写 20 条不依赖真实模型、不消耗 API 额度的接口测试，绘制功能框图、主流程图与数据库 ER 图，并完成课程设计报告。测试结果表明：原有 6 个合成脸型用例与 2 项健壮性检查全部通过；新增接口测试 20/20 通过，覆盖未检测到人脸、指标非法、口令错误、生成超时、JSON 存储降级等分支。系统单次完整流程的模型成本估算约为 0.31 元；若仅保留付费图像编辑、推荐改用免费文本模型，可降至约 0.30 元/次。真实照片的分类准确率、提示词质量与效果图质量仍需在具备 API Key 与标注样本的环境中补测。

**关键词：** 脸型分析；MediaPipe；多模态大模型；图像编辑；发型推荐；Node.js；接口测试

# Abstract

To reduce the cost of trial-and-error when choosing a hairstyle, this paper presents FaceFit, a face-shape analysis and hairstyle recommendation system based on multimodal large language models. The system extracts 478 facial landmarks with MediaPipe FaceLandmarker in the browser, computes interpretable geometric metrics such as face length-to-width ratio, jaw-to-cheek ratio, forehead-to-cheek ratio, jaw angle and symmetry, classifies the face into six types, and produces an explainable 0–100 harmony score. A zero-dependency Node.js backend sends the metrics and photo to a multimodal model for structured hairstyle recommendations, falls back to a local rule-based recommender when the model fails, and calls an image-editing model to generate an identity-preserving hairstyle preview. A queryable history API is also provided.

This work focuses on the backend, API testing and documentation: a filterable and paginated `/api/history` endpoint with detail lookup, stricter request validation and error codes for `/api/analyze` and `/api/generate`, a two-table SQLite schema with indexes, 20 mock-based integration tests that do not consume API quota, three design diagrams, and the course-design report. All 20 API tests and the existing algorithm tests pass. The estimated model cost is about ¥0.31 per complete flow, or about ¥0.30 when the recommendation model is replaced by a free text model and the paid image-editing model is retained. Real-photo accuracy, prompt quality and image-editing quality remain to be evaluated with an API key and annotated samples.

**Keywords:** face-shape analysis; MediaPipe; multimodal LLM; image editing; hairstyle recommendation; Node.js; API testing

<!-- toc -->

# 1 绪论

## 1.1 研究背景与意义

发型是个人形象中最直观、也最容易被改变的部分。但“什么发型适合我”通常依赖发型师经验，普通人很难在剪发前看到效果；一旦剪坏，恢复周期长、心理成本高。脸型是发型设计中最基础的约束之一：圆脸希望通过顶部蓬松和纵向线条拉长比例，方脸希望柔化下颌角，长脸希望增加横向宽度，心形脸需要平衡较宽的额头与较窄的下巴。若能把脸型判断、发型推荐和效果图预览串成一个低成本的流程，就能显著降低试错成本。

近年来，三条技术路线逐渐成熟：一是以 MediaPipe 为代表的人脸关键点检测，可以在普通笔记本甚至手机浏览器里实时运行；二是多模态大语言模型，能够同时理解照片与结构化指标，输出自然语言理由和 JSON；三是图像编辑扩散模型，能够在保留人物身份的前提下修改局部属性。把三者结合起来，可以做出“可解释的脸型分析 + 个性化的推荐 + 直观的效果图”的完整体验，适合作为人工智能图像处理课程的综合性设计题目。

本项目的意义主要有三点。第一，工程上把浏览器本地 CV、Node 后端、大模型 API、图像编辑 API 和 SQLite 存储串成完整闭环，覆盖了从数据采集到结果展示的主要环节。第二，算法上坚持“结论可回溯到指标”，避免只给一个黑箱标签，便于课堂演示和答辩解释。第三，产品上坚持“效果图失败不伪造”，文生图不能保留本人脸，就不能拿陌生人的图冒充效果图；这既是技术边界，也是诚信边界。

## 1.2 国内外研究现状

**人脸关键点与脸型分类。** 早期方法多基于主动形状模型（ASM）、主动外观模型（AAM）或 3D 形变模型（3DMM），需要较多的计算与配准。MediaPipe Face Mesh/FaceLandmarker 把 468/478 个三维关键点做成轻量级推理管线，提供浏览器 WASM 与移动端支持，使“本地实时关键点”成为现实。脸型分类方面，常见做法有两类：一类用几何比例规则（脸长宽比、下颌/颧骨比、额头/颧骨比等）做模糊匹配，优点是解释性强、无需训练数据；另一类把关键点或人脸图像送入 CNN/Transformer 做分类，优点是能学到更复杂的形状，但需要标注数据，且可解释性较弱。本项目采用第一类，把第二类留给后续用标注样本做对比。

**大模型推荐。** 多模态大模型（如 Qwen-VL 系列、GPT-4o、Gemini 等）可以同时处理图像与文本，适合“看图 + 看指标 + 写理由”的任务。工程上的关键不是“能不能调用”，而是输出可控：需要约定 JSON schema、限制推荐条数、对缺失字段做规范化、对超时/限流做重试与降级。提示词工程方面，常见做法是系统提示词约束角色与输出格式，用户提示词提供指标、发型库与交叉校验信息；更进一步的方案会让另一个视觉模型独立判断脸型，把“是否一致”作为提示词的一部分。

**图像编辑与身份保持。** 扩散模型（Stable Diffusion、Flux、Qwen-Image 等）让“文本指令编辑图像”成为可能。换发型任务的关键是身份保持：只改头发区域，不改五官、脸型、表情、背景。Qwen-Image-Edit 系列把图像编辑建模为“指令 + 输入图 → 输出图”，在保留主体方面表现较好；但它仍然可能失败（脸走形、发型没生效、背景变化），需要评估与重试。完全免费且能稳定保持身份的图像编辑 API 目前很少，这也是本项目成本的主要来源。

**现有工作的不足。** 不少“脸型测试”产品只给一个标签，缺少指标解释；不少“AI 换发型”产品直接用文生图，生成的是“另一个好看的人”，而不是用户本人；还有一些系统把推荐、生成、历史记录做成黑箱，失败后没有可操作的错误信息。本项目试图在这三点上做得更透明：指标可解释、推荐可降级、失败可重试，历史可追溯。

<!-- pagebreak -->

## 1.3 主要工作与分工

本项目按课程设计分工推进，各模块与负责人如下（姓名请按实际填写）：

| 模块 | 主要文件 | 负责人 | 状态 |
|---|---|---|---|
| 图像增强与预处理 | `public/enhance.js`（新增） | ________ | 规划/待集成 |
| 人脸分割与脸型算法 | `shared/faceShape.js`、`tools/extract_landmarks.py`、`tests/faceShape.test.mjs`、`public/segment.js`（新增） | ________ | 算法已实现，分割/校准待补 |
| 大模型集成 | `server/lib/prompts.js`、`recommend.js`、`generate.js` | ________ | 已实现，质量实验待补 |
| 前端 + PPT + 答辩 | `public/index.html`、`styles.css`、`app.js` | ________ | 基础版已实现，增强交互待补 |
| 后端 + 测试 + 文档 | `server/index.js`、`server/lib/store.js`、`tests/api.test.mjs`、`docs/*` | 本文作者 | 已完成 |

本文作者的具体工作：

1. 把 `/api/history` 从“最近 20 条”扩展为可查询接口：支持按脸型、来源、分数区间、生成状态、模型、analysisId、时间范围、关键词筛选，支持分页、排序、详情；新增 `/api/history/:id`。
2. 补齐 `/api/analyze` 与 `/api/generate` 的入参校验和错误码：`NO_FACE`、`INVALID_ANALYSIS`、`INVALID_IMAGE`、`INVALID_JSON`、`ANALYSIS_NOT_FOUND`、`TASK_NOT_FOUND` 等。
3. 设计并实现 `analyses`、`generations` 两张表及 5 个索引；保留 SQLite/JSON 双存储，查询行为一致。
4. 编写 `tests/api.test.mjs`：进程内 Mock 硅基流动 API，临时数据目录，20 条用例覆盖正常路径与异常分支，不消耗真实额度。
5. 绘制功能框图、主流程图、数据库 ER 图，编写 API/数据库/测试/免费 API 文档，完成本报告。
6. 调研免费 API，给出“分析可免费、效果图无可靠免费方案”的结论与三种落地方案。

<!-- pagebreak -->

## 1.4 报告结构

第 1 章介绍背景、现状与分工；第 2 章做需求分析；第 3 章给出总体架构与技术选型；第 4 章详细设计各模块，重点展开历史记录与数据库；第 5 章说明关键实现；第 6 章给出测试方案与结果；第 7 章做成本测算与免费 API 选型；第 8 章总结不足与后续工作；附录给出接口、测试用例、分工与待补清单。

# 2 需求分析

## 2.1 用户与使用场景

**目标用户**：想换发型但不确定是否适合的普通用户；需要快速给客户做发型建议的发型师；课堂演示中的教师与同学。

**典型场景**：

1. 用户在手机或电脑上传一张正面照片，几秒内看到脸型、评分与推荐理由。
2. 用户对某款推荐感兴趣，点击生成效果图，等待 20–60 秒后对比、下载或重试。
3. 用户回看之前的分析/生成记录，按脸型、状态、时间筛选。
4. 教师在课堂上展示“指标 → 脸型 → 推荐 → 效果图”的可解释链路。
5. 开发者在没有 API Key 的情况下跑通算法与接口测试。

## 2.2 功能需求

| 编号 | 功能 | 说明 | 优先级 | 当前状态 |
|---|---|---|---|---|
| F1 | 照片上传/拍照 | JPG/PNG，前端缩放到 ≤1024px | 高 | 上传已实现，摄像头待前端补 |
| F2 | 本地关键点 | MediaPipe 478 点，浏览器 WASM | 高 | 已实现 |
| F3 | 脸型与评分 | 6 类脸型、0–100 协调度、逐项评语 | 高 | 已实现 |
| F4 | 大模型推荐 | 3 条推荐 + 2 条规避 + 理由/打理要点 | 高 | 已实现，质量待评 |
| F5 | 效果图 | 保留本人脸，只换发型；进度/失败重试 | 高 | 已实现，质量待评 |
| F6 | 历史记录 | 分析/生成记录筛选、分页、详情 | 高 | 已实现 |
| F7 | 访问口令 | 保护消耗额度的 POST 接口 | 高 | 已实现 |
| F8 | 异常处理 | 无脸、指标非法、口令错误、超时、非法 JSON | 高 | 已实现并测试 |
| F9 | 移动端适配 | 响应式布局、拍照入口 | 中 | 基础布局已实现，待优化 |
| F10 | 增强对比/掩膜叠加 | 原图 vs 增强、头发/面部掩膜 | 中 | 规划/其他模块 |
| F11 | 隐私告知 | 说明照片是否上传第三方、如何保存 | 高 | 待补（当前页面文案需修正） |

## 2.3 非功能需求

| 类别 | 要求 | 落地方式 |
|---|---|---|
| 性能 | 本地关键点/评分在 1s 量级；生成 20–60s | WASM 本地推理；生成异步队列 + 轮询 |
| 可靠性 | 大模型失败不影响推荐主流程 | 本地规则 fallback；错误码 + 可读信息 |
| 可靠性 | 生成失败可重试，不伪造效果图 | `failed` 状态 + 前端重试；不降级文生图 |
| 安全 | 保护 API 额度；防目录穿越；限制 body | `ACCESS_CODE`、20MB 上限、静态路径校验 |
| 隐私 | 原图不写入日志；生成图集中存放 | 代码不记录图片；`uploads/`/`data/` 忽略提交 |
| 成本 | 单次完整流程 ≤ 0.35 元 | 模型选型 + 关闭不必要调用 + 队列 |
| 可维护 | 零第三方依赖，易部署 | Node 内置 http/sqlite；纯 ES Module |
| 可测试 | 不依赖真实 Key 跑通接口 | Mock 服务 + 临时数据目录 |
| 可解释 | 脸型/评分能回溯到指标 | 指标表 + 逐项评分 + 评语 |

## 2.4 用例分析

| 用例 | 参与者 | 前置条件 | 主流程 | 异常 |
|---|---|---|---|---|
| UC1 分析脸型 | 用户 | 有正面照片 | 上传 → 关键点 → 指标/评分 → 推荐 | 无脸、模型失败 |
| UC2 生成效果图 | 用户 | 已完成分析 | 选发型 → 提交 → 轮询 → 展示/下载 | 超时、额度不足、服务重启 |
| UC3 查询历史 | 用户/教师 | 有历史记录 | 打开历史 → 筛选/分页 → 查看详情 | 参数非法、空结果 |
| UC4 配置部署 | 开发者 | 有 API Key | 复制 .env → 填 Key → npm start | 未配置 Key、端口占用 |
| UC5 运行测试 | 开发者 | Node ≥22.5 | npm test / node tests/api.test.mjs | 沙箱子进程限制 |

## 2.5 约束与假设

- 课程设计不实现用户注册/登录；用访问口令做最低限度的额度保护。
- 真实“是否有人脸”由浏览器 MediaPipe 判断；后端只校验前端传来的指标契约，不做服务端人脸检测。
- 图像编辑模型可能失败；系统接受“失败并提示”，不接受“伪造本人效果图”。
- 免费 API 的额度/价格会变化；真实照片的准确率、提示词质量、效果图质量需要额外样本与 Key，本文不编造数据。

# 3 系统总体设计

## 3.1 设计原则

1. **本地优先**：关键点与几何分析在浏览器完成，减少上传、降低延迟、保护原始照片。
2. **可解释**：每个脸型/评分都能回到具体指标，避免黑箱标签。
3. **优雅降级**：大模型失败用本地规则；生成失败明确报错，不用文生图冒充。
4. **零依赖**：Node 内置 http/sqlite，前端原生 ES Module，部署简单。
5. **可测试**：接口与真实模型解耦，Mock 即可跑通异常分支。
6. **诚信边界**：不承诺“AI 效果图一定像本人”；失败就说失败。

## 3.2 系统架构

系统分为用户层、本地 CV 层、后端服务层、外部模型与存储层，如图 3-1 所示。

![图 3-1 FaceFit 功能框图](../images/fig-architecture.png)

*图 3-1 FaceFit 功能框图（虚线框为其他模块负责的规划能力）*

各层职责：

- **用户层**：上传/拍照、关键点叠加、评分、推荐卡片、生成轮询、历史查询。
- **本地 CV 层**：MediaPipe 478 点；`shared/faceShape.js` 计算指标、分类、评分；`enhance.js`/`segment.js` 为规划能力。
- **后端服务层**：路由、口令、校验、推荐、生成队列、历史查询、静态文件。
- **外部/存储层**：硅基流动 Chat/Images API；SQLite/JSON；`uploads/` 效果图。

主流程如图 3-2 所示：采集与本地分析 → 大模型推荐 → 效果图生成 → 展示与历史；每一阶段都配有异常分支。

![图 3-2 FaceFit 主流程图](../images/fig-main-flow.png)

*图 3-2 FaceFit 主流程图*

<!-- pagebreak -->

## 3.3 模块划分

| 模块 | 关键文件 | 职责 | 对外接口 |
|---|---|---|---|
| 前端页面 | `public/index.html`、`styles.css` | 四步式 UI、响应式布局 | 静态页面 |
| 前端逻辑 | `public/app.js` | 模型加载、关键点叠加、评分渲染、推荐、轮询 | `/api/*` |
| 脸型算法 | `shared/faceShape.js` | 指标、分类、评分、摘要 | 纯函数 |
| 后端入口 | `server/index.js` | 路由、口令、校验、错误码、静态文件 | HTTP |
| 推荐服务 | `server/lib/recommend.js` | LLM 推荐 + 规则兜底 + 视觉交叉校验 | `recommend()` |
| 生成服务 | `server/lib/generate.js` | 串行队列、超时/重试、状态机 | `createJob()`/`getJob()` |
| 模型封装 | `server/lib/siliconflow.js` | Chat/Images 请求、超时、重试、JSON 解析 | `chatCompletion()`/`generateImage()` |
| 存储 | `server/lib/store.js` | SQLite/JSON、查询、分页、索引 | `queryAnalyses()` 等 |
| 测试 | `tests/api.test.mjs` | Mock + 20 条接口测试 | Node test |

## 3.4 技术选型

| 环节 | 选型 | 理由 | 备选 |
|---|---|---|---|
| 人脸关键点 | MediaPipe FaceLandmarker | 浏览器 WASM、478 点、无需后端 GPU | dlib、3DMM、云端 API |
| 脸型算法 | 几何规则 + 模糊匹配 | 可解释、零训练数据、前后端共用 | CNN/Transformer 分类 |
| 后端 | Node 内置 `http` | 零依赖、启动快、课程设计够用 | Express/Koa/Fastify |
| 存储 | `node:sqlite` / JSON | 单文件、零依赖、可降级 | MySQL/PostgreSQL/Redis |
| 推荐 | Qwen3-VL-32B | 多模态、中文好、JSON 可控 | GLM-4V、GPT-4o、Gemini |
| 交叉校验 | Qwen3-VL-8B | 与推荐模型不同规格，保证独立性 | 另一个视觉模型 |
| 图像编辑 | Qwen-Image-Edit-2509 | 保留本人脸、指令编辑 | 本地 Qwen-Image-Edit、FLUX Kontext |
| 测试 | Node 内置 `node:test` | 零依赖、与项目一致 | Vitest/Jest |

## 3.5 部署与运行

```bash
# 环境：Node.js >= 22.5
node --version

# 配置：复制 .env.example 为 .env
copy .env.example .env
# 填入 SF_API_KEY；公网部署时设置 ACCESS_CODE

# 启动
npm start
# 打开 http://localhost:5173

# 测试
npm test
node tests/api.test.mjs
```

服务监听 `PORT`（默认 5173），静态资源来自 `public/`、`shared/`、`uploads/`。`.env`、`data/*.db`、`uploads/*` 均被 `.gitignore` 忽略。课程设计不引入 Docker/MySQL/Redis；线上部署只需要一个能跑 Node 22 的环境和模型 API Key。

## 3.6 关键设计决策

**为什么把脸型算法放本地？** 照片不必先上传就能得到指标；规则可解释；零模型调用成本；缺点是需要校准阈值，且受拍摄角度/刘海影响。

**为什么 LLM 只做推荐、不做判定？** 几何算法给出客观指标，LLM 负责把指标翻译成用户能理解的描述与搭配理由；视觉模型只做交叉校验，结果写进提示词，但推荐仍以几何指标为主。

**为什么效果图失败不降级到文生图？** 文生图无法保留本人脸，拿陌生人的图当“效果图”会误导用户。失败就明确报错，前端提供重试；这是产品诚信，也是答辩时“效果图失败怎么办”的答案。

**为什么用 Node 内置 http/sqlite？** 课程设计不需要额外依赖；`npm install` 都可以省略；SQLite 单文件部署简单；低版本 Node 自动降级 JSON，保证演示环境可启动。

# 4 详细设计

## 4.1 图像增强与预处理（规划/其他模块）

> 说明：`public/enhance.js` 由图像增强模块负责人实现；本节给出设计链与参数表模板，参数为设计初值，最终以实测为准。当前仓库尚未包含该文件，主流程也没有调用增强链。

设计目标：在不改变身份特征的前提下，降低噪声、改善对比度、校正曝光、增强发丝/轮廓细节，并做人脸对齐，为关键点与分割提供更稳定的输入。

| 步骤 | 算子 | 设计参数 | 选择理由 | 风险 |
|---|---|---|---|---|
| 1 | 解码 + 缩放 | 最长边 ≤1024px | 控制 base64 体积与推理耗时 | 过度缩放会丢发丝细节 |
| 2 | 去噪 | 双边滤波，d=9，σColor=75，σSpace=75 | 保边去噪，避免糊掉五官/发际线 | 参数过大显“塑料” |
| 3 | 对比度 | CLAHE，clipLimit=2.0，tileGrid=8×8 | 局部均衡，改善逆光/阴影 | 过强会放大噪声 |
| 4 | Gamma | γ=1.0（正常）；偏暗 0.8；偏亮 1.2 | 校正曝光，保持肤色 | 全局 Gamma 可能过曝 |
| 5 | 锐化 | USM，radius=1.0，amount=0.5，threshold=3 | 增强发丝/边缘 | 过量产生光晕 |
| 6 | 人脸对齐 | 双眼中心连线旋转，裁剪安全边距 10% | 降低侧转/滚转对比例的影响 | 大角度侧脸无法靠 2D 对齐修复 |

输出：原图 vs 增强后的并排/滑动对比图，前端展示；增强参数写入报告，便于复现。

**关键点稳定性实验（待补）**：准备 20 张不同光照/角度/发型的照片，对每张分别跑原图与增强图，记录 478 点中关键测量点（10/152/234/454/251/21/172/397/400/176/168/1）的像素偏移、脸长宽比/下颌比/对称度的变化，统计均值、标准差、最大偏移；结论用于判断增强链是否真的提升稳定性，而不是只“看起来更清晰”。该实验尚未执行，报告中保留表格模板。

## 4.2 人脸关键点与几何指标

MediaPipe FaceLandmarker 输出 478 个归一化关键点（x/y/z），前端按图片宽高转像素后计算指标。核心索引如下：

| 名称 | 索引 | 用途 |
|---|---:|---|
| 额头最高点 | 10 | 脸长起点（发际线附近） |
| 下巴最低点 | 152 | 脸长终点 |
| 左/右颧骨 | 234 / 454 | 颧骨宽 |
| 左/右额角 | 251 / 21 | 额头宽（避开刘海遮挡的发际线顶点） |
| 左/右下颌角 | 172 / 397 | 下颌宽 |
| 下巴左/右 | 400 / 176 | 下巴宽（比 148/377 更靠外） |
| 鼻梁根 / 鼻尖 | 168 / 1 | 中下面部高度、中线 |

指标定义（均为比值，和图片分辨率无关）：

- 脸长宽比 = `dist(10,152) / dist(234,454)`
- 中下面部高/颧骨宽 = `dist(168,152) / dist(234,454)`
- 额头/颧骨比 = `dist(251,21) / dist(234,454)`
- 下颌/颧骨比 = `dist(172,397) / dist(234,454)`
- 下巴/颧骨比 = `dist(400,176) / dist(234,454)`
- 下颌角 = ∠(颧骨, 下颌角, 下巴) 的左右平均
- 左右对称度 = `1 - |左颧骨到中线距离 - 右颧骨到中线距离| / (左 + 右)`

`extractMetrics()` 会校验关键点数量 ≥400，否则抛错；`analyzeLandmarks()` 一步返回指标、分类、评分和摘要。合成测试已验证比例指标与图片缩放无关。

## 4.3 脸型分类与协调度评分

### 4.3.1 六类脸型的经验区间

`PROFILES` 为每类脸型定义 5 个指标的理想区间，权重为：脸长宽比 3、下颌/颧骨比 2.5、额头/颧骨比 2、下颌角 1.5、下巴/颧骨比 1。指标落在区间内得满分，偏离越远得分越低；加权平均后取最高者作为判定，并保留全部 6 类分数与 runner-up。

| 脸型 | 长宽比 | 下颌/颧骨 | 额头/颧骨 | 下颌角 | 下巴/颧骨 |
|---|---|---|---|---|---|
| 鹅蛋脸 oval | 1.30–1.50 | 0.72–0.86 | 0.86–1.00 | 125–148 | 0.25–0.42 |
| 圆脸 round | 1.00–1.25 | 0.84–1.00 | 0.85–1.00 | 118–145 | 0.30–0.50 |
| 方形脸 square | 1.15–1.40 | 0.88–1.02 | 0.88–1.02 | 100–125 | 0.38–0.60 |
| 长脸 long | 1.50–1.90 | 0.72–0.90 | 0.82–1.00 | 125–150 | 0.25–0.45 |
| 心形脸 heart | 1.20–1.50 | 0.60–0.76 | 0.94–1.08 | 145–172 | 0.15–0.32 |
| 菱形脸 diamond | 1.25–1.55 | 0.60–0.78 | 0.72–0.86 | 140–168 | 0.18–0.35 |

> 这些区间是经验初值，尚未用 50–100 张标注样本校准。报告不把合成用例的 100% 当作真实准确率。

### 4.3.2 协调度评分

`scoreFace()` 用 5 个理想区间做柔和衰减：区间内 1 分，偏离后按高斯曲线下降，避免“差一点点就归零”。权重为脸长宽比 30、下颌/颧骨 25、额头/颧骨 20、下颌角 15、对称度 10，总分 0–100，并给出每项的当前值、标准区间、得分和评语。这样用户看到的不是“76 分”一个数字，而是“哪一项拉低了分数、为什么”。

### 4.3.3 可解释性

分类结果包含 `scores`（6 类匹配度）与 `runnerUp`；评分包含 `breakdown`（逐项）；提示词里也会带上这些指标，LLM 的理由必须引用具体数值或照片特征。这样答辩时可以回答“为什么是鹅蛋脸”“为什么扣分”，而不是“模型说的”。

## 4.4 人脸分割与姿态校正（规划/其他模块）

> 说明：`public/segment.js` 由人脸分割模块负责人实现；本节给出设计与校准方案。当前仓库尚未包含该文件，主流程也没有调用分割。

**分割**：接入 MediaPipe `selfie_multiclass_256x256`，输出头发、面部皮肤、身体等掩膜；`segmentHair(canvas)` 返回头发/面部区域的二值掩膜与置信度。用途：为“分割掩膜 + 发型图层”兜底合成做准备；前端可叠加显示掩膜，帮助用户理解“系统看到了哪里”。

**阈值校准**：收集 50–100 张标注脸型的照片，用 `tools/extract_landmarks.py` 批量导出指标，统计每类指标的分布（均值/标准差/分位数），重新拟合 `PROFILES` 与 `IDEAL` 区间；改完跑 `npm test`，并保留混淆矩阵与每类召回率。该实验尚未执行。

**姿态校正**：用关键点估算滚转/偏航/俯仰。可用眼内角（33/263）连线估滚转；鼻尖相对脸中线偏移估偏航；鼻尖-下巴/额头比例估俯仰。建议阈值：|roll| > 10°、|yaw| > 15°、|pitch| > 12° 时提示重拍；阈值需用样本校准。2D 关键点只能做近似，严重侧脸仍应拒绝。

## 4.5 大模型推荐

### 4.5.1 提示词结构

`RECOMMEND_SYSTEM` 约束角色与 JSON schema：`description`（2–3 句）、`recommendations`（恰好 3 条，含 name/reason/styling）、`avoid`（恰好 2 条）。`buildRecommendUserPrompt()` 把判定脸型、匹配度、次要倾向、协调度、7 项指标、发型库、可选的视觉交叉校验结果拼成用户提示。要求理由引用具体指标或照片特征，禁止空泛夸奖。

### 4.5.2 视觉交叉校验

`visionCrossCheck()` 用另一个多模态模型（Qwen3-VL-8B）独立判断脸型，返回 `{faceType, reason}`；主推荐模型会看到“另一个模型判断为 X，是否一致”。这不是为了投票，而是为了在描述里解释分歧（例如“算法判鹅蛋、视觉模型判心形，可能因为刘海遮挡额头”）。交叉校验失败不影响主流程。

### 4.5.3 输出规范化与兜底

`normalize()` 会过滤无效推荐、最多 3 条、按名称查发型库补齐 `id/prompt/styling`；不足 3 条时用本地规则补齐；`avoid` 不足 2 条时用规则补齐。`recommend()` 捕获所有 LLM 异常，返回 `source=fallback` 与 `llmError`，保证 `/api/analyze` 仍然 200 并落库。

### 4.5.4 提示词对比实验（待补）

计划 3 版提示词：

| 版本 | 输入 | 输出约束 | 评估指标 |
|---|---|---|---|
| V1 零样本 | 脸型标签 + 简单描述 | 自然语言 | 推荐合理性（1–5）、JSON 解析成功率 |
| V2 指标版 | 7 项指标 + 发型库 | JSON schema | 同上 + 理由是否引用指标 |
| V3 指标 + 照片 + 交叉校验 | 指标 + 照片 + 另一模型判断 | JSON schema + 分歧说明 | 同上 + 与几何算法一致率 |

评估方法：同一批 10 张真人照片，人工盲评推荐合理性；记录 JSON 解析成功/失败与失败原因；统计 token 与耗时。该实验尚未执行，报告中不填虚假数字。

## 4.6 效果图生成

### 4.6.1 队列与状态机

`generate.js` 用内存 `Map` 保存任务，串行队列 + `imageMinIntervalMs`（默认 3000ms）控制最小间隔，避免触发图像生成 IPM 限流。任务状态：`queued → running → done/failed`。`createJob()` 立即返回，`runJob()` 异步执行；前端每 2s 轮询。

### 4.6.2 超时与重试

`siliconflow.js` 用 `AbortController` 控制超时；`IMAGE_TIMEOUT_MS` 默认 240s；429/5xx 指数退避重试（`MAX_RETRY` 默认 2）；400/401/404 直接失败。`generate.js` 对编辑模型做候选列表（主模型 + `Qwen/Qwen-Image-Edit`），都失败才置 `failed`。

### 4.6.3 不降级到文生图

README 明确“效果图不设兜底”：文生图无法保留本人脸，拿陌生人的图当效果图会误导用户。失败时返回可读错误，前端展示重试按钮；这是本项目的产品边界。

### 4.6.4 效果图质量评估（待补）

计划 10 张真人照片 × 5 款发型，逐张记录：

| 维度 | 取值 | 说明 |
|---|---|---|
| 脸是否走形 | 是/否/轻微 | 五官、脸型、身份是否保持 |
| 发型是否生效 | 是/否/部分 | 长度、刘海、卷度是否符合提示 |
| 背景/服装 | 保持/变化 | 是否只改了头发 |
| 可用性 | 可用/勉强/不可用 | 是否愿意给用户看 |

统计“脸走形率、发型生效率、可用率”，并给出失败案例与重试建议。该实验尚未执行。

## 4.7 历史记录与数据库

### 4.7.1 需求与接口

原始 `/api/history` 只返回最近 20 条，且是数据库原始 snake_case 行，无法按脸型/状态/时间筛选。本文将其扩展为：

- `GET /api/history`：`kind/faceType/source/status/model/analysisId/minScore/maxScore/since/until/q/limit/offset/order/detail`；
- `GET /api/history/:id`：单条详情，含 `metrics/shape/score/recommendation`；
- 响应统一 camelCase，时间同时给毫秒与 ISO；
- 分页信息分表返回 `total/returned/hasMore`。

### 4.7.2 数据库表

数据库 ER 图如图 4-1 所示。

![图 4-1 数据库 ER 图](../images/fig-er.png)

*图 4-1 数据库 ER 图*

`analyses` 保存一次分析的指标、分类、评分、推荐；`generations` 保存一次生成任务的状态、模型、图片、错误。两表通过 `analysis_id` 形成 1:N。

**表 4-1 `analyses` 表**

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| id | TEXT | PK | UUID |
| created_at | INTEGER | NOT NULL | 毫秒时间戳 |
| face_type | TEXT | NOT NULL | 6 类脸型 |
| confidence | REAL | — | 0–100 |
| total_score | INTEGER | — | 0–100 |
| metrics_json | TEXT | NOT NULL | 几何指标 |
| shape_json | TEXT | NOT NULL | 分类结果 |
| score_json | TEXT | NOT NULL | 评分明细 |
| recommend_json | TEXT | — | 推荐 JSON |
| recommend_src | TEXT | — | llm/fallback |

**表 4-2 `generations` 表**

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| id | TEXT | PK | UUID |
| analysis_id | TEXT | FK → analyses.id | 可为空 |
| created_at | INTEGER | NOT NULL | 毫秒时间戳 |
| hairstyle_name | TEXT | NOT NULL | 发型名 |
| hairstyle_prompt | TEXT | — | 生成提示词 |
| status | TEXT | NOT NULL | queued/running/done/failed |
| model | TEXT | — | 编辑模型 |
| image_path | TEXT | — | /uploads/*.jpg |
| note | TEXT | — | 备注 |
| error | TEXT | — | 失败原因 |

索引：`created_at`、`face_type`、`status`、`analysis_id`。理由：默认按时间倒序；脸型/状态是高频筛选；analysisId 用于查某次分析的所有生成。SQLite 在课程设计规模（万级以内）足够。

### 4.7.3 查询实现

`store.js` 用参数绑定拼 WHERE，`order` 只允许 `asc/desc`，`limit` 夹在 1–100，`offset` 上限 100 万。SQLite 路径执行 `COUNT(*)` + `SELECT ... LIMIT ? OFFSET ?`；JSON 路径在内存中做同样的过滤/排序/分页，字段映射一致。`q` 在 analyses 搜 id/face_type/recommend_src/recommend_json，在 generations 搜 id/analysis_id/hairstyle_name/model/status。

### 4.7.4 JSON 降级

没有 `node:sqlite` 时，使用 `data/facefit.json`，写入后同步落盘；查询行为与 SQLite 一致。测试用 `FACE_FIT_STORE=json` 启动第二个实例，验证 analyze 与 history 正常。

## 4.8 访问控制、错误处理与隐私

### 4.8.1 访问控制

设置 `ACCESS_CODE` 后，`POST /api/analyze` 与 `POST /api/generate` 必须带 `X-Access-Code`；错误/缺失返回 401 + `needCode=true`，前端提示输入并保存在 `sessionStorage` 后重试。历史接口不消耗额度，默认公开；公网部署建议加鉴权。

### 4.8.2 错误码

| HTTP | code | 场景 |
|---|---|---|
| 400 | INVALID_JSON / INVALID_IMAGE / MISSING_FIELDS / INVALID_HAIRSTYLE / INVALID_ANALYSIS_ID / INVALID_TASK_ID / INVALID_QUERY / INVALID_HISTORY_ID | 请求格式/参数问题 |
| 401 | ACCESS_CODE_REQUIRED | 口令缺失/错误 |
| 404 | ANALYSIS_NOT_FOUND / TASK_NOT_FOUND / HISTORY_NOT_FOUND / NOT_FOUND | 资源不存在 |
| 413 | PAYLOAD_TOO_LARGE | 请求体 >20MB |
| 422 | NO_FACE / INVALID_ANALYSIS | 未检测到人脸/指标非法 |
| 500 | — | 未预期异常（不返回堆栈） |

### 4.8.3 安全细节

- 请求体上限 20MB，超过即 413 并销毁连接；
- 静态文件解析后必须位于允许目录内，防目录穿越；
- `.env`、`data/*.db`、`uploads/*` 不提交；
- 错误响应不返回堆栈；生成失败只返回可读原因；
- 生成图片统一存 `uploads/`，便于清理与审计。

<!-- pagebreak -->

### 4.8.4 隐私说明（需要修正页面文案）

当前页面底部写“照片不上传第三方”，但实际：

- 关键点与几何分析在浏览器本地完成，不上传；
- `/api/analyze` 会把 base64 照片发给硅基流动做多模态推荐/交叉校验；
- `/api/generate` 会把照片发给图像编辑模型。

准确表述应为：“关键点与几何分析在本地完成；调用大模型时会将照片发送至模型服务商。”建议增加隐私告知/同意，并提供“仅指标”模式；生产环境还应给历史接口加鉴权、给生成图设 TTL。

# 5 系统实现

## 5.1 项目结构

```text
facefit/
├── public/                  前端（原生 ES Module）
│   ├── index.html  styles.css  app.js
│   ├── vendor/mediapipe/     本地 MediaPipe 运行时
│   └── models/face_landmarker.task
├── shared/faceShape.js      指标/分类/评分（前后端共用）
├── server/
│   ├── index.js              HTTP 服务与路由
│   ├── config.js             环境变量
│   └── lib/
│       ├── siliconflow.js    API 封装（超时/重试/JSON）
│       ├── prompts.js        提示词
│       ├── recommend.js      推荐 + 兜底
│       ├── generate.js       生成队列
│       └── store.js          SQLite/JSON
├── data/hairstyles.json      发型库
├── uploads/                  生成图
├── tests/
│   ├── faceShape.test.mjs    算法测试
│   └── api.test.mjs          接口测试（新增）
└── docs/                     设计图、API/数据库/测试/报告（新增）
```

## 5.2 后端路由与启动

`server/index.js` 用 `http.createServer` 统一入口：`/api/*` 进 `handleApi`，`/uploads/*`、`/shared/*`、`public/*` 走静态文件。启动时打印实际端口与模型配置；`server.on('error')` 处理端口占用。

```js
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname.startsWith('/uploads/')) return serveStatic(res, UPLOAD_DIR, ...);
    // ...
  } catch (e) {
    const status = e.statusCode || 500;
    if (!res.headersSent) sendJson(res, status, { error: e.message, code: e.apiCode, detail: e.detail || '' });
  }
});
```

## 5.3 历史查询

`queryAnalyses()` 的 SQL 片段：

```js
const where = [];
const params = [];
if (f.faceType) { where.push('face_type = ?'); params.push(f.faceType); }
if (f.minScore !== null) { where.push('total_score >= ?'); params.push(f.minScore); }
if (f.since !== null) { where.push('created_at >= ?'); params.push(f.since); }
if (f.q) {
  const like = `%${f.q}%`;
  where.push('(id LIKE ? OR face_type LIKE ? OR recommend_src LIKE ? OR recommend_json LIKE ?)');
  params.push(like, like, like, like);
}
const total = db.prepare(`SELECT COUNT(*) AS n FROM analyses${whereSql}`).get(...params).n;
const rows = db.prepare(`SELECT ... ORDER BY created_at ${order} LIMIT ? OFFSET ?`)
  .all(...params, f.limit, f.offset);
```

`order` 只允许 `ASC/DESC`，`limit/offset` 在入口已校验并夹紧，避免 SQL 注入与超大分页。

## 5.4 分析入参校验

`normalizeAnalyzePayload()` 先处理“没脸”：

```js
if (body.faceDetected === false) throw apiError(422, '未检测到人脸...', 'NO_FACE');
if (!metrics || !shape || !score) throw apiError(422, '未检测到有效人脸数据...', 'NO_FACE');
```

再检查 7 项指标是否存在、比例是否在 0–5、下颌角 0–180、对称度 0–1、脸型是否在 6 类中、confidence/total 是否 0–100。校验通过后补齐 `shape.name/desc/runnerUp`、`score.level`，再调用推荐。

## 5.5 生成队列与状态

```js
export function createJob({ analysisId, imageDataUrl, hairstyleName, hairstylePrompt, shapeName }) {
  const id = randomUUID();
  const job = { id, analysisId, status: 'queued', /* ... */ };
  jobs.set(id, job);
  enqueue(() => runJob(job, imageDataUrl)).catch(() => {});
  return job;
}
```

`runJob()` 依次尝试 `config.editModel` 与 `Qwen/Qwen-Image-Edit`，成功则下载图片、置 `done`；全部失败置 `failed` 并写 `error`。前端轮询 `GET /api/generate/:id`，响应含 `progress`（0/60/100，展示用估算）。

## 5.6 前端集成

`public/app.js` 已实现：加载本地 MediaPipe、缩放到 1024px、关键点叠加、评分/推荐渲染、生成提交与 2s 轮询、401 口令提示与重试。前端增强（滑动对比、掩膜叠加、排队进度条、摄像头、移动端优化）由前端模块负责；后端接口已为其预留 `progress`、`pollUrl`、`error` 字段。

## 5.7 测试工具

`tests/api.test.mjs` 在测试进程内启动 Mock 硅基流动服务，再用临时端口启动真实 `server/index.js`；`FACE_FIT_DATA_DIR` 指向临时目录，`FACE_FIT_STORE=json` 可强制验证 JSON 降级；`stdio: 'ignore'` 避免沙箱管道限制；`after` 清理子进程、临时目录、测试生成图。

# 6 系统测试

## 6.1 测试环境

| 项 | 值 |
|---|---|
| 操作系统 | Windows 10（NT 10.0.26300，26H2） |
| Node.js | v24.21.0（内置 node:sqlite） |
| npm | 11.11.0 |
| 浏览器 | Chrome/Edge（手工验证基础流程） |
| 网络 | 接口测试使用本机 Mock，不访问硅基流动 |
| 数据 | 临时目录，测试结束删除 |
| Key | 假 Key `test-key`，Mock 不校验真实额度 |

## 6.2 算法测试

`npm test` 使用合成 478 点验证 6 类脸型与 2 项健壮性检查：

| 用例 | 预期 | 实际 | 结果 |
|---|---|---|---|
| 圆脸 | round | 圆脸 100% | 通过 |
| 鹅蛋脸 | oval | 鹅蛋脸 100% | 通过 |
| 方形脸 | square | 方形脸 100% | 通过 |
| 长脸 | long | 长脸 100% | 通过 |
| 心形脸 | heart | 心形脸 100% | 通过 |
| 菱形脸 | diamond | 菱形脸 100% | 通过 |
| 缩放不变性 | 比例不变 | 一致 | 通过 |
| 关键点不足 | 抛错 | 抛错 | 通过 |

合成用例只验证代码路径，不代表真实照片准确率；真实准确率需 50–100 张标注样本校准。

## 6.3 接口测试设计

- Mock `/v1/chat/completions`：视觉校验返回 oval；推荐返回 3+2 JSON；遇到“判定脸型：心形脸”返回 500，验证 fallback。
- Mock `/v1/images/generations`：正常返回图片 URL；`TIMEOUT_TRIGGER` 挂起 2s，触发 800ms 超时。
- 临时 `PORT`、`SF_API_BASE`、`ACCESS_CODE=test-access-code`、`MAX_RETRY=0`。
- 20 条用例覆盖健康检查、发型库、静态文件、鉴权、无脸、指标非法、非法 JSON/图片、analyze 正常/兜底、history 筛选/分页/详情/非法参数、generate 参数/成功/超时、任务不存在、未知 API、JSON 降级。

## 6.4 测试结果

| 测试集 | 用例数 | 通过 | 失败 |
|---|---:|---:|---:|
| 算法测试 | 6 + 2 | 8 | 0 |
| 接口测试 | 20 | 20 | 0 |

接口测试输出（节选）：

```text
✔ 健康检查返回模型、存储与口令配置
✔ 发型库接口返回完整列表
✔ 静态页面与共享算法模块可访问
✔ 访问口令错误 / 缺失时返回 401
✔ 未检测到人脸 / 指标缺失返回 422 NO_FACE
✔ 指标越界 / 未知脸型返回 422 INVALID_ANALYSIS
✔ 非法 JSON / 非法图片格式返回 400
✔ analyze 正常路径：大模型推荐 + 视觉交叉校验
✔ analyze 兜底路径：大模型失败时返回本地规则推荐
✔ history 支持按脸型 / 来源 / 分页筛选，并返回总数
✔ history 非法查询参数返回 400
✔ history 详情返回指标与推荐 JSON
✔ history 支持时间、分数、关键词与详情筛选
✔ generate 参数校验：缺字段 / 非法 analysisId
✔ generate 正常路径：入队 → 轮询 done → 图片可下载
✔ generate 超时：任务失败且错误含“超时”
✔ history 支持按生成状态 / 发型名筛选，并可查生成详情
✔ 未知生成任务返回 404
✔ 未知 API 返回 404
✔ JSON 存储降级路径可用（FACE_FIT_STORE=json）
ℹ tests 20  pass 20  fail 0
```

## 6.5 异常分支覆盖

| 分支 | 触发方式 | 结果 |
|---|---|---|
| 未检测到人脸 | `{faceDetected:false}` | 422 NO_FACE |
| 指标缺失 | `{}` | 422 NO_FACE |
| 指标越界 | `lengthWidthRatio=9` | 422 INVALID_ANALYSIS |
| 未知脸型 | `shape.type=banana` | 422 INVALID_ANALYSIS |
| 口令错误 | 错误 `X-Access-Code` | 401 ACCESS_CODE_REQUIRED |
| 非法 JSON | `{bad json` | 400 INVALID_JSON |
| 非法图片 | `image=not-a-data-url` | 400 INVALID_IMAGE |
| 生成超时 | `TIMEOUT_TRIGGER` | failed + error 含“超时” |
| analysisId 不存在 | 随机 UUID | 404 ANALYSIS_NOT_FOUND |
| 任务不存在 | 随机 taskId | 404 TASK_NOT_FOUND |
| 历史参数非法 | `limit=0`、`kind=banana`、`since=bad` | 400 INVALID_QUERY |
| JSON 存储 | `FACE_FIT_STORE=json` | analyze/history 正常，写 `facefit.json` |

<!-- pagebreak -->

## 6.6 未覆盖/待补测

| 项目 | 原因 | 建议 |
|---|---|---|
| 真实 LLM 推荐质量 | 无 API Key/真人样本 | 10 张真人 × 3 版提示词，人工评分 + JSON 成功率 |
| 真实图像编辑质量 | 同上，网络不稳定 | 10 张 × 5 款，记录脸走形/发型生效/可用性 |
| 50–100 张阈值校准 | 缺标注数据 | 用 `tools/extract_landmarks.py` 导出后重拟合 |
| 真实并发/限流 | Mock 未模拟 IPM/IPD | 真实 Key 5–10 并发，观察 429 与队列 |
| 前端 E2E | 无浏览器自动化环境 | 手工验证上传、轮询、失败重试、移动端 |
| 安全渗透 | 课程设计范围 | 目录穿越、超大 body、伪造 metrics |
| 历史鉴权 | 当前设计公开 | 公网部署加口令/管理员鉴权 |

## 6.7 测试结论

后端接口契约完整，正常路径、异常分支、历史查询、超时失败均有覆盖；SQLite 与 JSON 两条存储路径一致；LLM 失败不影响 analyze 返回；生成失败不伪造效果图。算法合成测试通过，但真实准确率与模型质量仍需补测。测试脚本可在 CI 中直接运行；建议在 `package.json` 增加 `test:api` 并与 `npm test` 串联。

# 7 成本测算与免费 API 方案

## 7.1 成本模型

按项目 README 的估算口径：

| 项目 | 模型 | 估算 |
|---|---|---|
| 推荐 | Qwen3-VL-32B-Instruct | ≈¥0.01/次 |
| 交叉校验 | Qwen3-VL-8B-Instruct | ≈¥0.001/次 |
| 效果图 | Qwen-Image-Edit-2509 | ¥0.30/张 |
| 合计 | — | ≈¥0.311/次 |

免费模式：

| 模式 | 推荐 | 校验 | 效果图 | 合计 |
|---|---|---|---|---|
| A 免费推荐 + 付费图 | ¥0 | ¥0 | ¥0.30 | ≈¥0.30/次 |
| B 全免费（参考图） | ¥0 | ¥0 | ¥0 | ¥0，但不是本人效果图 |
| C 本地编辑 | 本地 | 本地 | GPU 成本 | 无 API 费 |

> 以上为估算，不是实测账单；token 数、重试、失败率都会影响实际成本。

## 7.2 免费 API 调研

调研时间 2026-12-19，来源见文末。核心结论：

| 平台 | 免费能力 | 限制 | 对本项目的适用性 |
|---|---|---|---|
| 硅基流动 | GLM-Z1-9B-0414（文本，免费）；Kolors（文生图，免费） | 免费模型会调整 | 推荐可零成本；Kolors 不能保留本人脸 |
| 智谱 BigModel | GLM-4V-Flash（视觉理解，免费）；CogView-3-Flash（文生图，免费） | 需注册/实名/额度规则 | 分析可零成本；图像编辑仍需付费/本地 |
| OpenRouter | 多个 `:free` 视觉模型（Nemotron 3.5 Super VL、Gemma 4 等） | 速率限制、排队、可能下架 | 适合实验；无免费图片输出 |
| Cloudflare Workers AI | 10,000 Neurons/天 | 需账号；模型/单价以页面为准 | 低流量实验；图像编辑能力需确认 |
| ModelScope | API-Inference 免费 | 需绑定阿里云/实名；动态限流；魔粒 | 适合实验；不适合 SLA |

**结论**：分析/推荐可以做到接近零成本；**“保留本人脸的换发型效果图”没有可靠的免费 API**。免费文生图只能做参考图，不能冒充本人效果图。

## 7.3 推荐配置

**方案 A（推荐，零代码改动）**：

```dotenv
SF_TEXT_MODEL=THUDM/GLM-Z1-9B-0414
SF_USE_VISION_CHECK=0
SF_EDIT_MODEL=Qwen/Qwen-Image-Edit-2509
```

推荐免费但只看指标；效果图仍付费，约 ¥0.30/次。

**方案 B（全免费，需改代码）**：

```dotenv
SF_API_BASE=https://open.bigmodel.cn/api/paas/v4
SF_TEXT_MODEL=glm-4v-flash
SF_VISION_MODEL=glm-4v-flash
SF_EDIT_MODEL=cogview-3-flash
```

需要：`recommend.js` 的多模态判断识别 `4V`（或加 `SF_TEXT_MULTIMODAL`）；`siliconflow.js` 兼容 `data[0].url`；CogView 只能返回参考图，产品上必须标注“非本人效果”。

**方案 C（本地编辑）**：部署 Qwen-Image-Edit/FLUX Kontext，数据不出本机，无 API 费，但有 GPU 成本，适合后续。

## 7.4 风险

| 风险 | 建议 |
|---|---|
| 免费模型下架/限流 | 不作为答辩唯一依赖；保留付费 Key/本地规则 |
| 免费视觉质量不稳 | 50–100 张标注样本对比准确率；超时/重试 |
| 文生图冒充效果图 | 明确“参考图”，不要放进“本人效果图”位置 |
| 隐私 | 免费平台可能用数据改进服务；上传前告知 |
| 价格变动 | 报告写“以实时价格为准” |
| 实名/额度 | 智谱/ModelScope 提前注册测试 |

## 7.5 成本结论

课程设计答辩建议用“免费推荐 + 付费效果图”：把成本从 ¥0.311 降到 ¥0.30，同时保证效果图质量；如果预算极低，可以只演示推荐与参考图，但要明确区分“参考图”和“本人效果图”。

# 8 总结与展望

## 8.1 工作总结

本文完成了 FaceFit 的后端、测试与文档：把历史记录从“最近 20 条”扩展为可筛选、可分页、可查详情的接口；为 analyze/generate 补齐入参校验与错误码；设计两张表与索引，保留 SQLite/JSON 双存储；编写 20 条 Mock 接口测试，覆盖正常路径与关键异常分支；绘制功能框图、主流程图、ER 图；完成课程设计报告与免费 API 调研。

系统层面，项目把浏览器本地 CV、多模态 LLM、图像编辑 API 和 SQLite 串成闭环：脸型/评分可解释，推荐可降级，生成失败可重试，历史可追溯。测试结果说明接口契约与降级策略是按预期工作的；真实模型质量与脸型准确率仍需补测。

## 8.2 不足

1. **真实准确率未测**：合成用例 6/6 通过不代表真实照片准确率；`PROFILES/IDEAL` 仍是经验初值，需 50–100 张标注样本校准。
2. **真实模型质量未评**：10 张 × 5 款效果图、3 版提示词对比尚未执行；没有 API Key 与真人样本，本文不编造数据。
3. **增强/分割未集成**：`enhance.js`、`segment.js` 仍是规划；姿态校正、掩膜叠加、滑动对比尚未进入主流程。
4. **后端不做真实人脸检测**：只校验前端指标契约，恶意客户端可伪造指标；公网部署需加服务端检测/鉴权/限流。
5. **历史接口默认公开**：包含脸型/评分等敏感元数据；公网应加鉴权。
6. **隐私文案不一致**：页面写“照片不上传第三方”，实际 analyze/generate 会把照片发给模型服务商；需要修正文案或提供隐私模式。
7. **免费图像编辑缺失**：免费文生图不能保留本人脸；完整效果图仍需付费或本地 GPU。

## 8.3 展望

1. 收集 50–100 张标注脸型照片，完成阈值校准与混淆矩阵；把姿态校正、刘海遮挡处理纳入预处理。
2. 接入 `selfie_multiclass_256x256`，输出头发/面部掩膜；实现“分割掩膜 + 发型图层”的兜底合成，并明确标注“合成参考图”。
3. 完成 3 版提示词对比与 10×5 效果图评估，给出 JSON 成功率、推荐合理性、脸走形率、发型生效率、可用率。
4. 前端补齐滑动对比、掩膜叠加、排队进度条、失败重试按钮、摄像头拍照、移动端适配。
5. 公网部署：历史鉴权、生成图 TTL、限流/缓存、隐私告知与同意、成本上限。
6. 工程化：把 `node tests/api.test.mjs` 加入 `package.json` 与 CI；补充前端 E2E 与真实并发测试。
7. 成本优化：推荐切免费文本模型、关闭不必要的视觉校验；效果图尝试本地 Qwen-Image-Edit/FLUX Kontext，降低 API 费并提升隐私。

# 参考文献

[1] Google. MediaPipe Face Landmarker[EB/OL]. https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker, 2026-12-19.

[2] 硅基流动. 大模型 API 价格方案[EB/OL]. https://www.siliconflow.cn/pricing, 2026-12-19.

[3] 智谱 AI. GLM-4V-Flash[EB/OL]. https://docs.bigmodel.cn/cn/guide/models/free/glm-4v-flash, 2026-12-19.

[4] 智谱 AI. CogView-3-Flash[EB/OL]. https://docs.bigmodel.cn/cn/guide/models/free/cogview-3-flash, 2026-12-19.

[5] 智谱 AI. OpenAI API 兼容[EB/OL]. https://docs.bigmodel.cn/cn/guide/develop/openai/introduction, 2026-12-19.

[6] 智谱 AI. 图像生成 API[EB/OL]. https://docs.bigmodel.cn/api-reference/模型-api/图像生成, 2026-12-19.

[7] OpenRouter. Models API[EB/OL]. https://openrouter.ai/api/v1/models, 2026-12-19.

[8] Cloudflare. Workers AI Pricing[EB/OL]. https://developers.cloudflare.com/workers-ai/platform/pricing/, 2026-12-19.

[9] ModelScope. API-Inference 介绍[EB/OL]. https://modelscope.cn/docs/model-service/API-Inference/intro, 2026-12-19.

[10] ModelScope. API-Inference 使用限制[EB/OL]. https://modelscope.cn/docs/model-service/API-Inference/limits, 2026-12-19.

[11] Node.js. node:sqlite[EB/OL]. https://nodejs.org/api/sqlite.html, 2026-12-19.

[12] 全国信息安全标准化技术委员会. GB/T 35273—2020 信息安全技术 个人信息安全规范[S]. 北京: 中国标准出版社, 2020.

# 附录 A 接口摘要

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查、模型配置、存储类型 |
| GET | `/api/hairstyles` | 发型库 |
| GET | `/api/history` | 历史查询：kind/faceType/source/status/model/analysisId/minScore/maxScore/since/until/q/limit/offset/order/detail |
| GET | `/api/history/:id` | 单条详情 |
| POST | `/api/analyze` | 指标 → 推荐；需口令 |
| POST | `/api/generate` | 提交效果图；需口令；202 + taskId |
| GET | `/api/generate/:id` | 任务状态/进度/图片/错误 |

错误码：`NO_FACE`、`INVALID_ANALYSIS`、`INVALID_IMAGE`、`INVALID_JSON`、`ACCESS_CODE_REQUIRED`、`ANALYSIS_NOT_FOUND`、`TASK_NOT_FOUND`、`HISTORY_NOT_FOUND`、`INVALID_QUERY`、`PAYLOAD_TOO_LARGE`、`NOT_FOUND`。完整参数与示例见 `docs/api.md`。

# 附录 B 测试用例摘要

| # | 用例 | 预期 |
|---:|---|---|
| 1 | 健康检查 | 200，store 为 sqlite/json |
| 2 | 发型库 | 200，≥8 条 |
| 3 | 静态页面/共享模块 | 200，MIME 正确 |
| 4 | 口令缺失/错误 | 401，needCode=true |
| 5 | 未检测到人脸 | 422 NO_FACE |
| 6 | 指标缺失 | 422 NO_FACE |
| 7 | 指标越界 | 422 INVALID_ANALYSIS |
| 8 | 未知脸型 | 422 INVALID_ANALYSIS |
| 9 | 非法 JSON | 400 INVALID_JSON |
| 10 | 非法图片 | 400 INVALID_IMAGE |
| 11 | analyze 正常 | 200，source=llm，3+2，crossCheck |
| 12 | analyze 兜底 | 200，source=fallback，llmError |
| 13 | history 筛选/分页 | 200，过滤/分页正确 |
| 14 | history 非法参数 | 400 INVALID_QUERY |
| 15 | history 详情 | 200，含 metrics/recommendation |
| 16 | history 时间/分数/关键词 | 200，过滤/详情正确 |
| 17 | generate 参数校验 | 400/404 对应错误码 |
| 18 | generate 正常 | 202 → done → 图片 200 |
| 19 | generate 超时 | failed，error 含“超时” |
| 20 | generate 历史/任务不存在/未知 API/JSON 降级 | 200/404/404/200 |

完整表格见 `docs/test-report.md`。

# 附录 C 分工与提交记录

| 项 | 内容 |
|---|---|
| 分支 | `feature/backend-tests-docs` |
| 基线 | 上游 `main` @ `8c4e710e` |
| 新增/修改文件 | `server/index.js`、`server/lib/store.js`、`tests/api.test.mjs`、`docs/*` |
| 未改动文件 | `public/*`、`shared/faceShape.js`、`server/config.js`、`server/lib/prompts.js`、`recommend.js`、`generate.js`、`siliconflow.js`、`package.json`、`README.md` |
| 测试命令 | `npm test`；`node tests/api.test.mjs` |
| 启动命令 | `npm start`；`http://localhost:5173` |
| 合并方式 | 本地 `git checkout main && git merge --no-ff feature/backend-tests-docs`；推送到远端前请先解决与其他分支的冲突 |

# 附录 D 待补充清单

以下数据需要其他模块负责人或具备 API Key/样本的环境补充，本文不编造：

1. `public/enhance.js` 的最终算子参数、20 张照片增强前后关键点稳定性统计。
2. `public/segment.js` 的 selfie_multiclass 接入、50–100 张标注样本的阈值校准与混淆矩阵。
3. 3 版提示词的 JSON 解析成功率、推荐合理性人工评分。
4. 10 张真人 × 5 款发型的效果图评估（脸走形率、发型生效率、可用率）。
5. 真实 API 的 token/图片费用账单、真实并发/限流数据。
6. 前端滑动对比、掩膜叠加、排队进度条、摄像头、移动端适配的截图与验收记录。
7. 学校/学院报告模板要求的封面、字体、章节编号；如有模板，请替换 `docs/tools/build_report.py` 的样式后重新生成。
