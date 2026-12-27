# FaceFit API 文档

> 适用范围：`server/index.js`、`server/lib/store.js`、`tests/api.test.mjs`。
> 服务默认监听 `http://localhost:5173`，所有接口返回 JSON（静态文件除外）。

## 1. 约定

| 项 | 说明 |
|---|---|
| 请求体 | `application/json`，上限 **20 MB**（一张 base64 照片足够） |
| 鉴权 | 设置 `ACCESS_CODE` 后，分析、生成、任务查询、历史列表及详情、`/uploads/` 图片都需要请求头 `X-Access-Code: <口令>` |
| 时间 | 数据库存毫秒时间戳；响应同时给 `createdAtMs`（数字）和 `createdAt`（ISO 8601） |
| 图片 | `data:image/jpeg|png|webp;base64,...`，前端默认 JPEG，文件上限 10 MB，校验 Base64 与文件签名 |
| 错误 | `{ "error": "可读信息", "code": "机器码", "detail": ... }`；`detail` 可能为空 |

## 2. 接口一览

| 方法 | 路径 | 说明 | 是否消耗模型额度 |
|---|---|---|---|
| GET | `/api/health` | 健康检查、模型配置、存储类型 | 否 |
| GET | `/api/hairstyles` | 发型库 | 否 |
| GET | `/api/history` | 历史记录查询（筛选/分页） | 否 |
| GET | `/api/history/:id` | 单条历史详情 | 否 |
| POST | `/api/analyze` | 脸型指标 → 脸型描述与发型推荐 | AI 模式消耗 |
| POST | `/api/generate` | 提交效果图生成任务，返回 `taskId` | 是 |
| GET | `/api/generate/:id` | 查询任务状态 | 否 |

## 3. GET /api/health

响应示例：

```json
{
  "ok": true,
  "apiKeyConfigured": true,
  "accessCodeRequired": true,
  "store": "sqlite",
  "historyQuery": true,
  "models": {
    "text": "Qwen/Qwen3-VL-32B-Instruct",
    "vision": "Qwen/Qwen3-VL-8B-Instruct",
    "edit": "Qwen/Qwen-Image-Edit-2509",
    "fallbackImage": ""
  }
}
```

`store` 为 `sqlite` 或 `json`；`apiKeyConfigured=false` 时，`/api/analyze` 会走本地规则兜底，`/api/generate` 会失败。

## 4. GET /api/history

### 4.1 查询参数

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `kind` | `all` / `analyses` / `generations` | `all` | 查询哪张表；`all` 时两个列表都返回 |
| `limit` | 1–100 | 20 | 每张表返回条数；`kind=all` 时对两张表分别生效 |
| `offset` | 0–1000000 | 0 | 偏移量；`kind=all` 时对两张表分别生效 |
| `order` | `asc` / `desc` | `desc` | 按 `created_at` 排序 |
| `faceType` | `oval`/`round`/`square`/`long`/`heart`/`diamond` | — | 仅 analyses，精确匹配 |
| `source` | `llm` / `fallback` | — | 仅 analyses，精确匹配 |
| `minScore` | 0–100 | — | 仅 analyses，`total_score >=` |
| `maxScore` | 0–100 | — | 仅 analyses，`total_score <=` |
| `status` | `queued`/`running`/`done`/`failed` | — | 仅 generations，精确匹配 |
| `model` | 字符串 | — | 仅 generations，模糊匹配 |
| `analysisId` | UUID | — | 仅 generations，精确匹配 |
| `since` | 毫秒时间戳或 ISO 8601 | — | `created_at >=` |
| `until` | 毫秒时间戳或 ISO 8601 | — | `created_at <=` |
| `q` | ≤100 字符 | — | 关键词；analyses 搜 id/face_type/recommend_src/recommend_json，generations 搜 id/analysis_id/hairstyle_name/model/status |
| `detail` | `true`/`false`/`1`/`0` | false | analyses 额外返回 `metrics/shape/score/recommendation`；generations 额外返回 `hairstylePrompt` |

说明：

- `limit`、`offset`、`order` 对 `kind=all` 的两张表分别生效，分页信息分别放在 `pagination.analyses` / `pagination.generations`。
- `faceType` 等 analyses 专属参数在查 generations 时会被忽略；反之亦然。
- `since`/`until` 支持 `2026-12-19`、`2026-12-19T08:00:00Z`、`1766131200000`。
- `q` 不做 SQL 注入拼接，所有值走参数绑定。

### 4.2 响应示例

```json
{
  "kind": "all",
  "filters": {
    "kind": "all",
    "limit": 20,
    "offset": 0,
    "order": "desc",
    "faceType": "oval",
    "source": null,
    "status": null,
    "model": null,
    "analysisId": null,
    "minScore": null,
    "maxScore": null,
    "since": "2026-12-19T00:00:00.000Z",
    "until": null,
    "q": null,
    "detail": false
  },
  "pagination": {
    "limit": 20,
    "offset": 0,
    "order": "desc",
    "analyses": { "total": 1, "returned": 1, "hasMore": false },
    "generations": { "total": 2, "returned": 2, "hasMore": false }
  },
  "analyses": [
    {
      "id": "0f0d...",
      "createdAt": "2026-12-19T08:00:00.000Z",
      "createdAtMs": 1766131200000,
      "faceType": "oval",
      "faceTypeName": "鹅蛋脸",
      "confidence": 100,
      "totalScore": 96,
      "recommendSrc": "llm"
    }
  ],
  "generations": [
    {
      "id": "6f1a...",
      "analysisId": "0f0d...",
      "createdAt": "2026-12-19T08:01:00.000Z",
      "createdAtMs": 1766131260000,
      "hairstyleName": "侧分纹理短发",
      "status": "done",
      "model": "Qwen/Qwen-Image-Edit",
      "imageUrl": "/uploads/6f1a....jpg",
      "note": null,
      "error": null
    }
  ]
}
```

### 4.3 单条详情

`GET /api/history/:id`：

```json
{
  "kind": "analysis",
  "item": {
    "id": "0f0d...",
    "faceType": "oval",
    "metrics": { "lengthWidthRatio": 1.36, "...": "..." },
    "shape": { "type": "oval", "confidence": 100 },
    "score": { "total": 96, "breakdown": [] },
    "recommendation": { "source": "llm", "recommendations": [] }
  }
}
```

- 找不到返回 `404 HISTORY_NOT_FOUND`。
- `?kind=generations` 可强制只查生成任务。
- ID 同时命中两张表时（理论上不会，UUID），返回 analysis 并在 `also` 字段附带 generation。

## 5. POST /api/analyze

### 5.1 请求

```json
{
  "metrics": {
    "faceLength": 680,
    "cheekWidth": 500,
    "foreheadWidth": 460,
    "jawWidth": 400,
    "chinWidth": 170,
    "lowerFaceLength": 320,
    "lengthWidthRatio": 1.36,
    "lowerFaceRatio": 0.64,
    "foreheadCheekRatio": 0.92,
    "jawCheekRatio": 0.8,
    "chinCheekRatio": 0.34,
    "jawAngle": 136,
    "chinAngle": 120,
    "symmetry": 0.97
  },
  "shape": {
    "type": "oval",
    "name": "鹅蛋脸",
    "desc": "脸长宽比适中，轮廓柔和",
    "confidence": 100,
    "runnerUp": { "type": "round", "name": "圆脸", "score": 80 }
  },
  "score": { "total": 96, "level": "协调度较高", "breakdown": [] },
  "image": "data:image/jpeg;base64,...",
  "localOnly": false,
  "gender": "",
  "faceDetected": true
}
```

必填：`metrics`、`shape`、`score`；`image` 可选（不传则只按指标推荐，不做视觉交叉校验）。
可选字段 `gender` 接受 `male`、`female` 或空串。指定 `localOnly: true` 时请省略 `image` 或传 `null`。后端只使用发型库推荐，无需模型密钥，并向历史写入分析与推荐。

校验规则如下。

- `faceDetected === false` → `422 NO_FACE`；
- 缺少 `metrics/shape/score` → `422 NO_FACE`；
- 指标缺字段、比例超出 0–5、`jawAngle` 不在 0–180、`symmetry` 不在 0–1 → `422 INVALID_ANALYSIS`；
- `shape.type` 不在 6 类中、`confidence`/`score.total` 不在 0–100 → `422 INVALID_ANALYSIS`；
- `image` 不是合法 data URL → `400 INVALID_IMAGE`。

> 重要：真正的“未检测到人脸”发生在浏览器 MediaPipe 阶段；后端校验的是**前端传来的指标契约**，不是重新检测照片。接口测试里的 `NO_FACE` 是模拟该契约。

### 5.2 响应

```json
{
  "analysisId": "0f0d...",
  "localPreview": false,
  "description": "……",
  "recommendations": [
    { "name": "侧分纹理短发", "reason": "……", "styling": "……", "id": "side-part-textured", "prompt": "……" }
  ],
  "avoid": [{ "name": "微卷背头", "reason": "……" }],
  "source": "llm",
  "model": "Qwen/Qwen3-VL-32B-Instruct",
  "usage": { "prompt_tokens": 1200, "completion_tokens": 800, "total_tokens": 2000 },
  "crossCheck": { "faceType": "oval", "reason": "……", "model": "Qwen/Qwen3-VL-8B-Instruct" }
}
```

- `source=fallback` 表示使用发型库推荐。模型调用失败时会有 `llmError`。
- `localPreview=true` 表示本次使用本机模式或服务未配置密钥，前端不提交生成任务。
- 无论 LLM 成功与否，只要输入合法就返回 200 并落库；这是“推荐不中断”的设计。

## 6. POST /api/generate

请求：

```json
{
  "analysisId": "0f0d...",
  "image": "data:image/jpeg;base64,...",
  "hairstyleName": "侧分纹理短发",
  "hairstylePrompt": "侧分纹理短发，顶部蓬松有层次，两侧修剪短",
  "shapeName": "鹅蛋脸"
}
```

响应（202）：

```json
{
  "taskId": "6f1a...",
  "status": "queued",
  "pollUrl": "/api/generate/6f1a...",
  "pollAfterMs": 2000
}
```

说明：

- `createJob` 会立即启动队列，返回时 `status` 可能是 `queued` 或 `running`，前端应以 `taskId` 为准轮询。
- 传了 `analysisId` 但记录不存在 → `404 ANALYSIS_NOT_FOUND`。
- 生成失败不降级到文生图：避免拿陌生人的图当“效果图”。失败任务返回 `status=failed` 和 `error`，前端展示重试按钮。

## 7. GET /api/generate/:id

```json
{
  "taskId": "6f1a...",
  "status": "done",
  "progress": 100,
  "imageUrl": "/uploads/6f1a....jpg",
  "model": "Qwen/Qwen-Image-Edit",
  "note": null,
  "error": null,
  "hairstyleName": "侧分纹理短发",
  "createdAt": "2026-12-19T08:01:00.000Z",
  "updatedAt": "2026-12-19T08:01:40.000Z",
  "pollAfterMs": null
}
```

任务状态依次为 `queued`、`running`、`done` 或 `failed`。阶段进度 `progress` 为排队 0、模型请求 35、备用模型请求 45、下载 78、终态 100。终态以 `status` 区分成功与失败。等待时 `queuePosition` 从 1 开始。

进度查询只读。任务状态在入队、启动、结束时持久化。服务重启后仍可查询任务，未完成的任务标为失败。不存在的任务返回 `404 TASK_NOT_FOUND`。取图时使用返回的 `imageUrl`，不要固定扩展名。

## 8. 错误码

| HTTP | code | 触发场景 |
|---|---|---|
| 400 | `INVALID_JSON` | 请求体不是合法 JSON |
| 400 | `INVALID_IMAGE` | 图片不是 `data:image/...;base64` |
| 400 | `MISSING_FIELDS` | generate 缺少 `image` / `hairstyleName` |
| 400 | `INVALID_HAIRSTYLE` | 发型名/提示词/脸型名过长 |
| 400 | `INVALID_ANALYSIS_ID` | analysisId 格式不合法 |
| 400 | `INVALID_TASK_ID` | 任务 ID 含 `/` 或为空 |
| 400 | `INVALID_QUERY` | history 参数非法（limit/kind/since/score 等） |
| 400 | `INVALID_HISTORY_ID` | history 详情 ID 非法 |
| 401 | `ACCESS_CODE_REQUIRED` | 口令缺失/错误，`needCode=true` |
| 404 | `ANALYSIS_NOT_FOUND` | analysisId 不存在 |
| 404 | `TASK_NOT_FOUND` | 生成任务不存在 |
| 404 | `HISTORY_NOT_FOUND` | 历史记录不存在 |
| 404 | `NOT_FOUND` | 未知接口 |
| 413 | `PAYLOAD_TOO_LARGE` | 请求体超过 20 MB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Content-Type 需要 application/json |
| 429 | `QUEUE_FULL` | 等待任务已达 IMAGE_QUEUE_LIMIT |
| 422 | `NO_FACE` | 未检测到人脸 / 缺少指标 |
| 422 | `INVALID_ANALYSIS` | 指标或脸型/评分超出合理范围 |
| 500 | — | 未预期异常（不返回堆栈） |
| 504 | — | 上游超时（通常被 fallback 或生成任务吸收，不直接返回） |

## 9. curl 示例

```bash
# 健康检查
curl http://localhost:5173/api/health

# 最近 5 条已完成的生成记录
curl -H "X-Access-Code: your-code" "http://localhost:5173/api/history?kind=generations&status=done&limit=5"

# 按脸型 + 时间筛选分析记录，并带出指标详情
curl -H "X-Access-Code: your-code" "http://localhost:5173/api/history?kind=analyses&faceType=oval&since=2026-12-01&detail=1"

# 提交分析（需要口令）
curl -X POST http://localhost:5173/api/analyze \
  -H "Content-Type: application/json" \
  -H "X-Access-Code: your-code" \
  -d @analyze.json
```

## 10. 已知边界

1. 配置访问口令后，持有同一口令的使用者可以查看同一批历史记录和生成图片。
2. AI 模式会向硅基流动提交照片。本机模式仍会把比例、脸型、评分与偏好提交给本服务。
3. 队列仅支持一个进程使用同一数据目录。重启后需要重新选图才能重试中断的任务。
4. **真实人脸检测不在后端**：后端只校验指标契约；恶意客户端可以伪造指标。公网部署应增加服务端人脸检测或限流/鉴权。
