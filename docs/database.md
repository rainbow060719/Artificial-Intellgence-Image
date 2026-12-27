# 数据库设计

> 实现文件：`server/lib/store.js`
> 首选：Node 22+ 内置 `node:sqlite`，数据库文件 `data/facefit.db`（WAL 模式）。
> 降级：没有 `node:sqlite` 时，自动使用 `data/facefit.json`，接口行为保持一致。
> 测试：`FACE_FIT_DATA_DIR` 可把数据目录指向临时目录；`FACE_FIT_STORE=json` 可强制验证 JSON 降级路径。

## 1. 设计目标

1. **一次分析一条记录**：保存指标、分类、评分、推荐结果，方便回看和统计。
2. **一次生成一条任务**：状态可追踪（queued/running/done/failed），失败原因可追溯。
3. **查询友好**：按时间、脸型、来源、状态、分数、关键词筛选，支持分页。
4. **零外部依赖**：SQLite 单文件即可运行，不引入 MySQL/Redis。
5. **可降级**：Node 版本较低或编译环境没有 SQLite 时，JSON 文件也能跑通。

## 2. 表结构

### 2.1 `analyses`（脸型分析记录）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | TEXT | PK | UUID，接口返回的 `analysisId` |
| `created_at` | INTEGER | NOT NULL | 毫秒时间戳 |
| `face_type` | TEXT | NOT NULL | `oval/round/square/long/heart/diamond` |
| `confidence` | REAL | — | 分类匹配度 0–100 |
| `total_score` | INTEGER | — | 协调度总分 0–100 |
| `metrics_json` | TEXT | NOT NULL | 几何指标 JSON |
| `shape_json` | TEXT | NOT NULL | 分类结果 JSON（含 `scores`、`runnerUp`） |
| `score_json` | TEXT | NOT NULL | 评分明细 JSON |
| `recommend_json` | TEXT | — | LLM/规则推荐结果 JSON |
| `recommend_src` | TEXT | — | `llm` / `fallback` |

### 2.2 `generations`（效果图生成记录）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | TEXT | PK | UUID，接口返回的 `taskId` |
| `analysis_id` | TEXT | FK → `analyses.id` | 可为空；接口会校验存在性 |
| `created_at` | INTEGER | NOT NULL | 毫秒时间戳 |
| `updated_at` | INTEGER | 可空 | 最近一次状态变化的毫秒时间戳，旧记录回退到创建时间 |
| `hairstyle_name` | TEXT | NOT NULL | 发型名称 |
| `hairstyle_prompt` | TEXT | — | 发给图像编辑模型的描述 |
| `status` | TEXT | NOT NULL | `queued/running/done/failed` |
| `model` | TEXT | — | 实际使用的图像编辑模型 |
| `image_path` | TEXT | — | `/uploads/<taskId>.<jpg|png|webp>` |
| `note` | TEXT | — | 预留备注 |
| `error` | TEXT | — | 失败原因（脱敏后的可读信息） |

## 3. DDL

```sql
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS analyses (
  id            TEXT PRIMARY KEY,
  created_at    INTEGER NOT NULL,
  face_type     TEXT NOT NULL,
  confidence    REAL,
  total_score   INTEGER,
  metrics_json  TEXT NOT NULL,
  shape_json    TEXT NOT NULL,
  score_json    TEXT NOT NULL,
  recommend_json TEXT,
  recommend_src TEXT
);

CREATE TABLE IF NOT EXISTS generations (
  id             TEXT PRIMARY KEY,
  analysis_id    TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER,
  hairstyle_name TEXT NOT NULL,
  hairstyle_prompt TEXT,
  status         TEXT NOT NULL,
  model          TEXT,
  image_path     TEXT,
  note           TEXT,
  error          TEXT,
  FOREIGN KEY (analysis_id) REFERENCES analyses(id)
);

CREATE INDEX IF NOT EXISTS idx_analyses_created_at ON analyses(created_at);
CREATE INDEX IF NOT EXISTS idx_analyses_face_type ON analyses(face_type);
CREATE INDEX IF NOT EXISTS idx_generations_created_at ON generations(created_at);
CREATE INDEX IF NOT EXISTS idx_generations_status ON generations(status);
CREATE INDEX IF NOT EXISTS idx_generations_analysis_id ON generations(analysis_id);
```

## 4. 索引说明

| 索引 | 服务的查询 |
|---|---|
| `idx_analyses_created_at` | 默认按时间倒序、`since/until` 范围 |
| `idx_analyses_face_type` | `faceType=` 精确筛选 |
| `idx_generations_created_at` | 生成记录时间排序/范围 |
| `idx_generations_status` | `status=done/failed` 筛选 |
| `idx_generations_analysis_id` | 按 `analysisId` 查某次分析的所有生成任务 |

> SQLite 的数据量在课程设计规模（万级以内）足够；如果未来上量，再考虑组合索引 `(face_type, created_at)`、`(status, created_at)`。

## 5. JSON 字段约定

`metrics_json`：

```json
{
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
}
```

`shape_json`：

```json
{
  "type": "oval",
  "name": "鹅蛋脸",
  "desc": "脸长宽比适中，轮廓柔和",
  "confidence": 100,
  "scores": { "oval": 100, "round": 80, "square": 70, "long": 60, "heart": 50, "diamond": 40 },
  "runnerUp": { "type": "round", "name": "圆脸", "score": 80 }
}
```

`recommend_json`：LLM 返回的 `description/recommendations/avoid/source/model/usage/crossCheck`，以及失败时的 `llmError`。

## 6. 查询示例

```sql
-- 最近 20 条分析
SELECT id, created_at, face_type, confidence, total_score, recommend_src
FROM analyses
ORDER BY created_at DESC
LIMIT 20 OFFSET 0;

-- 鹅蛋脸、评分 >= 90、最近 7 天
SELECT *
FROM analyses
WHERE face_type = 'oval'
  AND total_score >= 90
  AND created_at >= ?
ORDER BY created_at DESC;

-- 已完成的生成任务，按发型名/模型搜索
SELECT *
FROM generations
WHERE status = 'done'
  AND (hairstyle_name LIKE ? OR model LIKE ?)
ORDER BY created_at DESC;
```

## 7. JSON 降级

`store.js` 在 SQLite 不可用时：

- 读取 `data/facefit.json`（不存在则初始化 `{analyses: [], generations: []}`）；
- 每次状态变化先写入临时文件，再重命名替换 JSON 文件。查询不触发写入。
- 查询在内存中做同样的过滤、排序、分页，字段映射与 SQLite 路径一致；
- 适合演示/低并发；并发写入较多时仍建议 SQLite。

测试已覆盖该路径：`tests/api.test.mjs` 的最后一条用例用 `FACE_FIT_STORE=json` + 临时目录启动服务，验证 analyze 与 history 正常。

## 8. 数据生命周期与隐私

- `analyses` 保存的是**指标与推荐结果**，不保存原图。
- `generations.image_path` 指向 `uploads/<taskId>.<jpg|png|webp>`，是生成后的效果图；`uploads/` 已被 `.gitignore` 忽略。
- 数据库文件 `data/*.db` 与 `data/facefit.json` 已被 `.gitignore` 忽略，不应提交。
- AI 模式会将照片发给模型服务商。本机模式仅向本服务提交测量、评分和偏好。
- 设置 `ACCESS_CODE` 后，读取历史、查询生成状态和下载图片都要提供同一口令。不同使用者共享记录。
- 同一目录限一个服务进程。启动时自动补充 `updated_at`，将上一进程遗留的排队和运行中任务标为失败。
- 历史和效果图未设置自动清理期限。临时部署可分别用 `FACE_FIT_DATA_DIR` 与 `FACE_FIT_UPLOAD_DIR` 隔离两类文件。
