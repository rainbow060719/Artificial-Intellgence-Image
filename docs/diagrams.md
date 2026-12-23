# 设计图

本目录同时提供两种形式：

- **Mermaid 源文件**（`docs/diagrams/*.mmd`）：可在 GitHub、Typora、VS Code 中直接渲染，方便修改；
- **PNG 图片**（`docs/images/*.png`）：用于课程设计报告和 PPT 插图。

重新生成 PNG：

```bash
python docs/tools/build_diagrams.py
```

> 依赖：Python 3 + matplotlib；脚本会自动使用 Windows 的微软雅黑/黑体字体。

## 1. 功能框图

![功能框图](images/fig-architecture.png)

源文件：[architecture.mmd](diagrams/architecture.mmd)

```mermaid
flowchart LR
  subgraph U["用户与前端"]
    B["浏览器 UI<br/>上传 / 摄像头 / 结果展示 / 历史"]
  end
  subgraph C["本地 CV（免费、可解释）"]
    MP["MediaPipe FaceLandmarker<br/>478 关键点"]
    FS["shared/faceShape.js<br/>指标 / 6 类脸型 / 协调度评分"]
    EN["public/enhance.js（规划）<br/>去噪 / CLAHE / Gamma / 锐化 / 对齐"]
    SG["public/segment.js（规划）<br/>selfie_multiclass 掩膜"]
  end
  subgraph S["Node.js 后端（零依赖）"]
    R["HTTP Router<br/>静态文件 + /api/* + 口令校验"]
    A["POST /api/analyze<br/>校验 → 推荐 → 落库"]
    G["POST /api/generate<br/>串行队列 + 超时 / 重试"]
    H["GET /api/history<br/>筛选 / 分页 / 详情"]
    ST["store.js<br/>SQLite 优先，JSON 降级"]
  end
  subgraph X["外部模型（硅基流动，可替换）"]
    LLM["Chat Completions<br/>Qwen3-VL-32B / 8B"]
    IMG["Images Generations<br/>Qwen-Image-Edit-2509"]
  end
  subgraph D["持久化"]
    DB[("data/facefit.db<br/>analyses / generations")]
    UP["uploads/&lt;taskId&gt;.jpg"]
  end
  B --> MP --> FS --> A
  B -. 规划 .-> EN
  B -. 规划 .-> SG
  B -->|"fetch /api/*"| R
  R --> A
  R --> G
  R --> H
  A --> LLM
  G --> IMG
  A --> ST
  G --> ST
  H --> ST
  ST --> DB
  IMG --> UP
  UP -. 静态下载 .-> B
```

## 2. 主流程图

![主流程图](images/fig-main-flow.png)

源文件：[main-flow.mmd](diagrams/main-flow.mmd)

```mermaid
flowchart TD
  START([开始]) --> UP[上传照片 / 摄像头拍照]
  UP --> RS[前端缩放到 1024px 以内]
  RS --> MP[MediaPipe 提取 478 个关键点]
  MP --> FACE{检测到人脸?}
  FACE -- 否 --> RETRY[提示换一张正面清晰照片] --> UP
  FACE -- 是 --> MET[计算几何指标]
  MET --> CLS[脸型分类 + 协调度评分]
  CLS --> AN[POST /api/analyze]
  AN --> AUTH{口令正确?}
  AUTH -- 否 --> CODE[401 需要访问口令] --> AN
  AUTH -- 是 --> VALID{指标完整且在合理范围?}
  VALID -- 否 --> ERR[422 NO_FACE / INVALID_ANALYSIS] --> RETRY
  VALID -- 是 --> LLM[多模态推荐 + 视觉交叉校验]
  LLM --> OK{模型调用成功?}
  OK -- 否 --> FB[本地规则推荐 source=fallback]
  OK -- 是 --> SAVE[保存 analyses]
  FB --> SAVE
  SAVE --> SHOW[展示推荐]
  SHOW --> SEL[用户选择发型]
  SEL --> GEN[POST /api/generate]
  GEN --> QUEUE[串行队列]
  QUEUE --> EDIT[图像编辑模型]
  EDIT --> DONE{成功?}
  DONE -- 是 --> IMG[下载图片 / generations done]
  DONE -- 否 --> FAIL[generations failed]
  IMG --> POLL[前端轮询 / 展示 / 下载]
  FAIL --> RETRYBTN[失败重试按钮] --> GEN
  POLL --> HIS[GET /api/history]
  HIS --> END([结束])
```

## 3. 数据库 ER 图

![数据库 ER 图](images/fig-er.png)

源文件：[er.mmd](diagrams/er.mmd)

```mermaid
erDiagram
  ANALYSES ||--o{ GENERATIONS : "analysis_id"
  ANALYSES {
    TEXT id PK "UUID"
    INTEGER created_at "毫秒时间戳"
    TEXT face_type "oval/round/square/long/heart/diamond"
    REAL confidence "0-100"
    INTEGER total_score "0-100"
    TEXT metrics_json "几何指标 JSON"
    TEXT shape_json "分类结果 JSON"
    TEXT score_json "评分明细 JSON"
    TEXT recommend_json "LLM 推荐 JSON"
    TEXT recommend_src "llm / fallback"
  }
  GENERATIONS {
    TEXT id PK "UUID"
    TEXT analysis_id FK "analyses.id"
    INTEGER created_at "毫秒时间戳"
    TEXT hairstyle_name "发型名称"
    TEXT hairstyle_prompt "生成提示词"
    TEXT status "queued/running/done/failed"
    TEXT model "图像编辑模型 ID"
    TEXT image_path "/uploads/<taskId>.jpg"
    TEXT note "备注"
    TEXT error "失败原因"
  }
```

## 4. 接口时序图（可选）

源文件：[sequence.mmd](diagrams/sequence.mmd)

```mermaid
sequenceDiagram
  autonumber
  participant B as 浏览器
  participant S as Node 服务
  participant DB as SQLite / JSON
  participant LLM as 硅基流动
  B->>S: POST /api/analyze
  S->>S: 口令 + 指标校验
  S->>LLM: 视觉交叉校验
  LLM-->>S: faceType
  S->>LLM: 推荐 JSON
  LLM-->>S: recommendations
  S->>DB: INSERT analyses
  S-->>B: 200 analysisId + 推荐
  B->>S: POST /api/generate
  S->>DB: INSERT generations(queued)
  S-->>B: 202 taskId
  S->>LLM: images/generations
  LLM-->>S: image URL
  S->>S: 下载到 uploads/
  S->>DB: UPDATE generations(done)
  loop 每 2 秒
    B->>S: GET /api/generate/:id
    S-->>B: status / progress / imageUrl
  end
  B->>S: GET /api/history
  S->>DB: 筛选 + 分页
  S-->>B: analyses + generations + pagination
```
