# FaceFit · 脸型分析 + 发型推荐 + 换发型效果图

电脑端优先的脸型分析与试发型工具。支持选图、拖放、粘贴和摄像头拍照。浏览器提取 478 个关键点，分析比例，推荐发型并比较前后效果。

| 首页 | 脸型分析 |
|---|---|
| ![FaceFit 首页](docs/images/screenshot-home.png) | ![脸型分析](docs/images/screenshot-analysis.png) |

## 快速开始

在 `facefit` 目录中用 Node.js 22.5 或以上版本运行，无需安装运行时依赖。

```powershell
npm start
```

打开 [FaceFit](http://localhost:5173)。可按 `Ctrl+V` 粘贴照片，用方向键切换发型偏好、照片视图和历史分类。修改偏好后点击“更新发型推荐”，无需重新选图。

- **照片仅在本机处理**。不配置密钥时自动使用此模式。浏览器只提交测量数据、评分和偏好，服务保存分析与发型库推荐。预览由本机叠加发型轮廓，可能露出原来的头发，下载后由用户自行保存。
- **AI 推荐与试发型**。首次使用时可将 `.env.example` 复制为 `.env`，填写 `SF_API_KEY` 后重启服务。已有 `.env` 时直接编辑。配置后默认开启 AI 模式，可在选图前勾选“照片仅在本机处理”。AI 推荐会向本服务及硅基流动发送增强后的照片，试发型时发送保留完整构图的缩放原图，调用可能产生费用。
- **历史与访问口令**。服务保存指标、推荐和 AI 效果图，不将上传原图写入数据库。历史记录由使用者共享。设置 `ACCESS_CODE` 后，分析、生成、查询任务、历史与效果图都需口令。浏览器在当前标签页保存口令。
- **模型加载**。人脸关键点模型与 MediaPipe 已随项目提供。首次查看分割掩膜时才尝试下载分割模型。无法下载时使用关键点近似轮廓。

### 测试

```powershell
npm test
npm run check:hairstyles
node enhance/tools/test_enhance.mjs
npm run test:ui
```

接口测试使用模拟服务、临时数据库和临时图片目录。UI 测试需 Edge 与 Playwright，可从项目依赖或 npx 缓存加载。用例覆盖识别与重试、偏好、进度、历史、桌面快捷操作及口令取图。

发型库 `data/hairstyles.json` 含 30 款发型。校验脚本检查字段和不同脸型、偏好下的推荐覆盖。

## 技术路线

| 环节 | 实现 | 模型 / 库 | 成本 |
|---|---|---|---|
| 人脸关键点 | 浏览器本地推理 | MediaPipe FaceLandmarker（478 点） | 免费 |
| 脸型指标与评分 | 纯规则计算，可解释 | `shared/faceShape.js` | 免费 |
| 脸型交叉校验 | 多模态大模型独立判脸型 | `Qwen/Qwen3-VL-8B-Instruct` | ≈¥0.001/次 |
| 脸型描述 + 发型推荐 | 多模态大模型（看照片 + 指标） | `Qwen/Qwen3-VL-32B-Instruct` | ≈¥0.01/次 |
| 换发型效果图 | 图像编辑 | `Qwen/Qwen-Image-Edit-2509` | ¥0.30/张 |

> AI 生成失败时显示原因并提供本地轮廓预览。前端会标注合成方式。已提交的生成任务可关闭页面后从历史查看，超时后请先检查记录再决定是否重试。

## 目录结构

```
facefit/
├── public/                  前端（原生 ES Module，无构建步骤）
│   ├── index.html  styles.css  app.js  dom.js
│   ├── api.js  history.js
│   ├── processing.js  enhance-worker.js  enhance.js
│   ├── segment.js  hair-preview.js  portrait.svg
│   ├── vendor/mediapipe/     本地化的 MediaPipe 运行时
│   └── models/face_landmarker.task
├── shared/faceShape.js       ★ 脸型指标 / 分类 / 评分（前后端共用）
├── server/
│   ├── index.js              HTTP 服务与路由
│   ├── config.js             环境变量配置
│   └── lib/
│       ├── siliconflow.js    API 封装（超时、重试、JSON 解析）
│       ├── prompts.js        提示词模板
│       ├── recommend.js      推荐服务（LLM + 规则兜底）
│       ├── generate.js       有界任务队列、状态保存和重启处理
│       ├── images.js         图片大小、签名和类型检查
│       └── store.js          SQLite 存储
├── data/hairstyles.json      发型库
├── uploads/                  生成的效果图
├── tests/faceShape.test.mjs  算法自测
└── tools/extract_landmarks.py 批量导出关键点（用于校准阈值）
```

## 主流程

1. 浏览器检查文件类型、10 MB 上限与 320 像素最小短边，缩放至最长边 1024 像素以内。
2. 先检测原图，再在 Web Worker 中降采样、对齐和增强。增强前后对比使用同一个变换矩阵。增强失败时仍可分析原图。
3. 前端展示脸型与协调度，并根据所选模式向 `/api/analyze` 请求推荐。
4. 选择推荐后，在本机合成轮廓，或提交 `/api/generate`。后端在状态变化时写入数据库，前端按 `pollAfterMs` 更新进度。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查与当前模型配置 |
| GET | `/api/hairstyles` | 发型库 |
| POST | `/api/analyze` | 入参 `{metrics, shape, score, image, gender, localOnly}`，返回描述与推荐 |
| POST | `/api/generate` | 入参 `{analysisId, image, hairstyleName, hairstylePrompt, shapeName}`，返回 `taskId` |
| GET | `/api/generate/:id` | 查询任务：`queued / running / done / failed` |
| GET | `/api/history` | 分页查询分析与生成记录 |
| GET | `/api/history/:id` | 查询单条详情 |
| GET | `/uploads/:file` | 取回生成结果，扩展名与实际格式一致 |

## 数据库表

- `analyses`：一次脸型分析的指标、分类、评分与推荐结果
- `generations`：一次效果图生成任务的状态、模型、图片路径

默认使用 `node:sqlite`，数据库位于 `data/facefit.db`。启动会为旧表补充 `updated_at`。同一数据目录只运行一个服务进程。进程重启后，未完成的任务标为中断，因为队列不保存原图。

## 线上部署

- 服务必须监听 `PORT` 环境变量（`server/config.js` 已支持），沙箱会自动注入。
- **务必设置 `ACCESS_CODE`**，否则拿到链接的任何人都能消耗你的 API 额度。
- 部署后先访问 `/api/health` 确认 `apiKeyConfigured: true`；若为 `false`，说明 `.env` 没有随源码上传，需要在沙箱环境变量里补上 `SF_API_KEY`。
- 数据库用 SQLite / JSON 文件即可，不要引入 MySQL / Redis 等外部服务，否则无法发布。

## 已知限制与待优化

1. **分析精度**。脸型匹配度和协调度是几何参考值。侧脸、遮挡和镜头畸变会影响结果。大角度偏转时应重新拍照。
2. **生成队列**。`IMAGE_CONCURRENCY` 默认 1，`IMAGE_MIN_INTERVAL_MS` 默认 3000，`IMAGE_QUEUE_LIMIT` 默认允许等待 8 个任务。请按服务商额度调整，队列满时返回 429。
3. **图像生成**。请求超时或取图失败不会自动再次生图。仅在主模型明确拒绝请求（400、404、422）且配置了备用编辑模型时尝试切换。实际价格与结果取决于模型服务商。
4. **共享使用**。口令保护整个服务的历史，未做逐用户隔离。请妥善管理数据目录和生成图片。

## 图像增强与预处理模块（`enhance/` + `public/enhance.js`）

主程序在 `public/enhance-worker.js` 中调用 `FaceEnhance.enhance`。增强模块使用纯像素运算。启动后可打开 [增强对比演示](http://localhost:5173/enhance/demo.html)。实验过程与参数说明见 `enhance/README.md` 和 `enhance/REPORT.md`。

说明：`public/enhance.js` 是前端集成副本，`enhance/public/enhance.js` 是给 `enhance/tools/` 脚本用的同一份文件（脚本里用相对路径 `../public/enhance.js`），改代码时两份同步。
