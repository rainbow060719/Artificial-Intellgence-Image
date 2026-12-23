# 系统设计说明

> 配套图：`docs/diagrams.md`、`docs/images/fig-architecture.png`、`fig-main-flow.png`、`fig-er.png`。
> 代码入口：`server/index.js`、`shared/faceShape.js`、`public/app.js`。

## 1. 目标与边界

FaceFit 是一个课程设计 MVP：用户上传一张正面照片，系统在浏览器本地提取 478 个人脸关键点，按几何规则判定 6 类脸型并给出可解释的协调度评分；后端调用多模态大模型生成 3 条发型推荐；用户选定后，调用图像编辑模型生成“保留本人脸、只换发型”的效果图；所有分析与生成记录可查询。

**边界**：

- 不做人脸身份识别/比对，只做脸型几何特征与发型建议。
- 不把生成图当作“真实效果承诺”；图像编辑模型可能失败或走形，失败时明确报错，不用文生图伪造本人。
- 课程设计阶段不做用户体系；用访问口令保护会消耗额度的接口。

## 2. 总体架构

系统分四层：

| 层 | 组件 | 职责 |
|---|---|---|
| 用户层 | `public/index.html`、`styles.css`、`app.js` | 上传/拍照、关键点叠加、评分展示、推荐卡片、生成轮询、历史查询（历史 UI 待前端补） |
| 本地 CV 层 | MediaPipe FaceLandmarker、`shared/faceShape.js` | 478 关键点、几何指标、6 类脸型、协调度评分；全部在浏览器完成 |
| 后端服务层 | `server/index.js`、`server/lib/*` | 路由、口令、校验、推荐、生成队列、历史查询、静态文件 |
| 外部/存储层 | 硅基流动 Chat/Images API、`data/facefit.db`、`uploads/` | 多模态推荐、图像编辑、记录与图片持久化 |

### 2.1 功能模块

| 模块 | 文件 | 状态 |
|---|---|---|
| 图像增强与预处理 | `public/enhance.js`（待新增） | 规划/其他模块 |
| 人脸分割 | `public/segment.js`（待新增） | 规划/其他模块 |
| 关键点与脸型算法 | `shared/faceShape.js`、`tools/extract_landmarks.py`、`tests/faceShape.test.mjs` | 已实现（阈值待校准） |
| 大模型推荐 | `server/lib/prompts.js`、`recommend.js`、`siliconflow.js` | 已实现 |
| 效果图生成 | `server/lib/generate.js` | 已实现（无免费图像编辑兜底） |
| 历史记录 | `server/index.js`、`server/lib/store.js` | 已实现 |
| 接口测试 | `tests/api.test.mjs` | 已实现（20 条） |
| 前端交互 | `public/*` | 基础版已实现；滑动对比、掩膜叠加、进度条、摄像头待前端补 |
| 报告/PPT/答辩 | `docs/*` | 本文档负责 |

## 3. 关键数据流

### 3.1 分析流程

1. 前端把图片缩放到最长边 ≤1024px，`MediaPipe FaceLandmarker` 在浏览器 WASM 中提取 478 点。
2. `analyzeLandmarks()` 计算比例指标、6 类脸型匹配度、协调度评分（逐项可解释）。
3. 前端 `POST /api/analyze`，携带 `metrics/shape/score/image`。
4. 后端校验口令、指标完整性/范围；调用视觉模型做一次独立脸型判断（可选），再调用推荐模型输出 JSON。
5. 推荐结果规范化（补齐名称/理由/打理要点），写入 `analyses`，返回 `analysisId`。
6. 模型失败时 `recommend()` 捕获异常，改用本地发型库规则推荐，`source=fallback`，主流程不中断。

### 3.2 生成流程

1. 用户点“就选这款”，前端 `POST /api/generate`。
2. 后端校验 `analysisId` 是否存在、图片格式、发型名/提示词长度；创建任务并入队，立即返回 202 + `taskId`。
3. 队列串行执行，控制最小间隔（默认 3000ms），避免触发图像生成 IPM 限流。
4. 调用 `Qwen-Image-Edit`，下载结果到 `uploads/<taskId>.jpg`，更新 `generations.status=done`。
5. 任一步失败：`status=failed`，写入可读 `error`；不降级到文生图。
6. 前端每 2s 轮询 `GET /api/generate/:id`，展示进度/结果/错误。

### 3.3 历史查询

- `GET /api/history` 支持 `kind/faceType/source/status/model/analysisId/minScore/maxScore/since/until/q/limit/offset/order/detail`。
- 两张表分别过滤、排序、分页；返回 `pagination.analyses` / `pagination.generations`。
- `GET /api/history/:id` 返回单条详情（含 JSON 字段）。
- 所有值参数绑定，`order` 只允许 `asc/desc`，`limit` 上限 100。

## 4. 关键设计决策

### 4.1 为什么脸型算法放本地？

- 478 点推理在浏览器 WASM 中完成，照片不必先上传即可得到指标；
- 规则可解释：每个脸型/评分都能回溯到具体比例；
- 零模型调用成本，适合课堂演示和大量试错；
- 缺点是阈值需要标注样本校准，且拍摄角度/刘海会影响指标。

### 4.2 为什么 LLM 只做“推荐”，不做“判定”？

- 几何算法给出客观指标，LLM 负责把指标翻译成用户能理解的描述和搭配理由；
- 视觉模型仅做交叉校验，结果会写进 prompt，但推荐仍以几何指标为主；
- LLM 输出必须是 JSON，后端做 schema 规范化，缺字段时用发型库补齐。

### 4.3 为什么效果图失败不降级到文生图？

- 文生图无法保留本人脸，拿陌生人的图当“效果图”会误导用户；
- 失败就明确报错，前端提供重试；
- 这是产品诚信问题，也是报告里“效果图失败怎么办”的答案。

### 4.4 为什么用 Node 内置 http / sqlite？

- 课程设计不需要引入 Express/Koa 等依赖，`npm install` 都可以省略；
- `node:sqlite` 是 Node 22+ 内置能力，单文件数据库，部署简单；
- 低版本 Node 自动降级 JSON，保证演示环境可启动。

### 4.5 可靠性与降级

| 故障 | 行为 |
|---|---|
| 未配置 `SF_API_KEY` | analyze 走本地规则推荐；generate 失败并提示检查 Key |
| LLM 超时/5xx/JSON 解析失败 | analyze 走 fallback，不影响落库 |
| 图像编辑超时 | 任务 `failed`，错误含“超时”，前端可重试 |
| 图像编辑 429/5xx | `siliconflow.js` 指数退避重试（`MAX_RETRY`，默认 2） |
| 服务重启 | 内存任务丢失，`GET /api/generate/:id` 404；历史仍在数据库 |
| 请求体过大 | 413，连接关闭 |
| 静态目录穿越 | 解析后必须位于允许目录内，否则 404 |

## 5. 部署与运行

```bash
# 1. Node >= 22.5
node --version

# 2. 配置
copy .env.example .env
# 编辑 .env：SF_API_KEY、ACCESS_CODE（公网必填）、模型 ID

# 3. 启动
npm start
# http://localhost:5173

# 4. 测试
npm test                      # 脸型算法
node tests/api.test.mjs       # 接口测试（Mock，不消耗额度）
# 正常非沙箱环境也可以用：node --test tests/api.test.mjs
```

- 服务监听 `PORT`（默认 5173），静态资源来自 `public/`、`shared/`、`uploads/`。
- `.env`、`data/*.db`、`uploads/*` 均被 `.gitignore` 忽略。
- 线上需要设置 `ACCESS_CODE`，否则任何拿到链接的人都能消耗 API 额度。

## 6. 已知限制

1. 脸型阈值未经 50–100 张标注样本校准，真实准确率未测。
2. 图像增强/人脸分割/姿态校正尚未集成到主流程。
3. 效果图质量依赖图像编辑模型；免费 API 中没有可靠的“保留本人脸”方案。
4. 后端不重新检测人脸，只校验前端指标契约；恶意客户端可伪造指标。
5. `/api/history` 默认公开；公网部署建议加鉴权。
6. 页面“照片不上传第三方”的文案与实际调用模型服务的行为不一致，需要修正或提供隐私模式。
7. 真实 LLM 质量实验（10 张 × 5 款、3 版提示词）尚未执行，报告里以“待补充”标注。
