# 测试报告

> 被测版本：`feature/backend-tests-docs`（基于上游 `main` @ `8c4e710e`）
> 测试对象：`server/index.js`、`server/lib/store.js`、`/api/health`、`/api/hairstyles`、`/api/analyze`、`/api/generate`、`/api/history`
> 测试脚本：`tests/api.test.mjs`（新增）；`tests/faceShape.test.mjs`（原有算法测试）

## 1. 测试目标

1. 验证 `/api/history` 的筛选、分页、详情、非法参数处理。
2. 覆盖 `/api/analyze` 的正常路径、LLM 兜底、无脸/指标非法、无口令/错误口令、非法 JSON/图片。
3. 覆盖 `/api/generate` 的入队、成功、超时、参数校验、analysisId 不存在、任务不存在。
4. 验证 SQLite 主路径与 JSON 降级路径行为一致。
5. 不依赖真实大模型、不消耗 API 额度、不把测试数据写进开发数据库。

## 2. 测试环境

| 项 | 值 |
|---|---|
| 操作系统 | Windows 10（NT 10.0.26300，26H2） |
| Node.js | v24.21.0（内置 `node:sqlite`） |
| npm | 11.11.0 |
| 浏览器 | Chrome/Edge（手工验证前端基础流程；本次接口测试不依赖浏览器） |
| 网络 | 测试使用本机 Mock API，不访问硅基流动 |
| 数据目录 | `FACE_FIT_DATA_DIR` 指向系统临时目录；测试结束删除 |
| 上传目录 | 测试生成的 `uploads/<taskId>.jpg` 在 `after` 中删除 |
| 模型 Key | 使用假 Key `test-key`；Mock 服务校验请求结构，不校验真实 Key |

## 3. 运行方式

```bash
# 算法测试（原有）
npm test

# 接口测试（新增；直接运行 node 即可，不依赖 node --test 的子进程）
node tests/api.test.mjs

# 在普通非沙箱环境也可以：
node --test tests/api.test.mjs
```

> 本机 DSH 沙箱下 `node --test` 会因测试运行器自身用管道启动子进程而报 `spawn EPERM`；直接 `node tests/api.test.mjs` 可以正常执行。普通 Windows/macOS/Linux 环境两种方式都可以。
> `package.json` 未改动（避免与其他同学的文件冲突）；合并后可在 `scripts` 中增加 `"test:api": "node tests/api.test.mjs"`，并让 `test` 同时跑算法与接口测试。

## 4. 测试设计

### 4.1 Mock 设计

测试进程内启动一个 Mock 硅基流动服务：

| Mock 路由 | 行为 |
|---|---|
| `POST /v1/chat/completions` | 视觉校验返回 `{faceType:"oval"}`；普通推荐返回 3 条推荐 + 2 条规避的 JSON；用户提示含“判定脸型：心形脸”时返回 500，用于验证 fallback |
| `POST /v1/images/generations` | 正常返回图片 URL；提示含 `TIMEOUT_TRIGGER` 时挂起 2s，触发后端 `AbortController` 超时 |
| `GET /files/test.png` | 返回 1×1 PNG，供 `downloadImage()` 下载 |

真实服务用临时端口启动，`SF_API_BASE` 指向 Mock；`MAX_RETRY=0`、`IMAGE_TIMEOUT_MS=800`、`IMAGE_MIN_INTERVAL_MS=0` 让超时用例快速、确定。

### 4.2 隔离设计

- `FACE_FIT_DATA_DIR=<temp>`：SQLite/JSON 都写到临时目录，不污染 `data/facefit.db`。
- `FACE_FIT_STORE=json`：强制走 JSON 降级，验证两条存储路径。
- `stdio: 'ignore'`：避免沙箱下管道捕获子进程输出导致 EPERM。
- `after` 中杀掉子进程、删除临时目录和测试生成的 uploads 文件。

## 5. 测试结果汇总

| 测试集 | 用例数 | 通过 | 失败 | 结论 |
|---|---:|---:|---:|---|
| 脸型算法（`npm test`） | 6 个合成脸型 + 2 个健壮性检查 | 8 | 0 | 通过 |
| 后端接口（`node tests/api.test.mjs`） | 20 | 20 | 0 | 通过 |

接口测试运行输出（节选）：

```text
▶ FaceFit API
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
✔ FaceFit API (1742ms)
ℹ tests 20
ℹ pass 20
ℹ fail 0
```

## 6. 接口测试用例明细

| # | 用例 | 端点/分支 | 预期 | 结果 |
|---:|---|---|---|---|
| 1 | 健康检查 | `GET /api/health` | 200；`store` 为 `sqlite/json`；`accessCodeRequired=true` | 通过 |
| 2 | 发型库 | `GET /api/hairstyles` | 200；列表 ≥8 条；每条有 `id/name/prompt` | 通过 |
| 3 | 静态页面 / 共享模块 | `GET /`、`GET /shared/faceShape.js` | 200；HTML/JS MIME 正确 | 通过 |
| 4 | 口令缺失 / 错误 | `POST /api/analyze`、`POST /api/generate` | 401；`code=ACCESS_CODE_REQUIRED`；`needCode=true` | 通过 |
| 5 | 未检测到人脸 | `POST /api/analyze` `{faceDetected:false}` | 422；`code=NO_FACE` | 通过 |
| 6 | 指标缺失 | `POST /api/analyze` `{}` | 422；`code=NO_FACE` | 通过 |
| 7 | 指标越界 | `lengthWidthRatio=9` | 422；`code=INVALID_ANALYSIS` | 通过 |
| 8 | 未知脸型 | `shape.type=banana` | 422；`code=INVALID_ANALYSIS` | 通过 |
| 9 | 非法 JSON | `POST /api/analyze` `{bad json` | 400；`code=INVALID_JSON` | 通过 |
| 10 | 非法图片 | `image=not-a-data-url` | 400；`code=INVALID_IMAGE` | 通过 |
| 11 | analyze 正常 | 合法 metrics/shape/score/image | 200；`source=llm`；3 推荐/2 规避；`crossCheck.faceType=oval` | 通过 |
| 12 | analyze 兜底 | 心形脸触发 Mock 500 | 200；`source=fallback`；有 `llmError` | 通过 |
| 13 | history 筛选/分页 | `kind=analyses&faceType=oval`、`limit/offset/order` | 200；过滤正确；`total/returned/hasMore` 正确 | 通过 |
| 14 | history 非法参数 | `kind=banana`、`limit=0/101`、`faceType=banana`、`status=unknown`、`since=bad`、`minScore>maxScore` | 400；`code=INVALID_QUERY` | 通过 |
| 15 | history 详情 | `GET /api/history/:analysisId` | 200；`kind=analysis`；含 `metrics/recommendation` | 通过 |
| 16 | history 时间/分数/关键词 | `since/until`、`minScore/maxScore`、`q=侧分纹理短发&detail=1` | 200；过滤正确；`detail` 带指标 | 通过 |
| 17 | generate 参数校验 | 缺字段 / 图片非法 / analysisId 不存在 | 400/400/404；对应错误码 | 通过 |
| 18 | generate 正常 | 合法请求 | 202 + `taskId`；轮询到 `done`；图片 200 image/jpeg | 通过 |
| 19 | generate 超时 | `hairstylePrompt=TIMEOUT_TRIGGER` | 任务 `failed`；`error` 含“超时” | 通过 |
| 20 | generate 历史 | `status=done/failed`、`q=侧分`、`model=Qwen`、`analysisId`、详情 | 200；过滤/详情正确 | 通过 |
| 21 | 任务不存在 | `GET /api/generate/not-a-real-task` | 404；`code=TASK_NOT_FOUND` | 通过 |
| 22 | 未知 API | `GET /api/nope` | 404；`code=NOT_FOUND` | 通过 |
| 23 | JSON 降级 | `FACE_FIT_STORE=json` 启动第二实例，analyze + history | 200；`store=json`；`facefit.json` 写入 1 条 | 通过 |

> 注：表中 23 行是对 20 个 `test()` 的拆分描述；有些用例包含多个断言/子场景。

## 7. 算法测试明细

`npm test` 使用合成 478 点关键点验证 6 类脸型：

| 用例 | 构造特征 | 预期 | 实际 | 结果 |
|---|---|---|---|---|
| 圆脸 | 长宽比 1.10，下颌/颧骨 0.88 | round | 圆脸 100% | 通过 |
| 鹅蛋脸 | 长宽比 1.36，下颌/颧骨 0.80 | oval | 鹅蛋脸 100% | 通过 |
| 方形脸 | 长宽比 1.28，下颌/颧骨 0.92 | square | 方形脸 100% | 通过 |
| 长脸 | 长宽比 1.70 | long | 长脸 100% | 通过 |
| 心形脸 | 额头/颧骨 0.98，下颌/颧骨 0.68 | heart | 心形脸 100% | 通过 |
| 菱形脸 | 额头/颧骨 0.80，下颌/颧骨 0.70 | diamond | 菱形脸 100% | 通过 |
| 缩放不变性 | 同一关键点放大 2 倍 | 比例指标不变 | 一致 | 通过 |
| 关键点不足 | 仅 10 个点 | 抛错 | 抛错 | 通过 |

**重要说明**：合成用例只证明“代码路径与阈值逻辑按预期工作”，**不代表真实照片分类准确率**。真实准确率需要 50–100 张标注脸型的照片，用 `tools/extract_landmarks.py` 导出指标后做混淆矩阵；该实验尚未执行（缺少标注样本/API Key）。

## 8. 未覆盖/待补测

| 项目 | 原因 | 建议 |
|---|---|---|
| 真实 LLM 推荐质量 | 无 API Key / 真人照片样本 | 用 10 张真人对 3 版提示词做人工评分与 JSON 成功率统计 |
| 真实图像编辑质量 | 同上；本地网络对图像接口不稳定 | 线上沙箱跑 10 张 × 5 款，逐张记录“脸是否走形/发型是否生效” |
| 50–100 张阈值校准 | 缺标注数据 | 用 `tools/extract_landmarks.py` 批量导出后重拟合 `PROFILES/IDEAL` |
| 真实并发/限流 | Mock 未模拟 IPM/IPD | 用真实 Key 做 5–10 并发，观察 429 与队列 |
| 前端浏览器 E2E | 无浏览器自动化环境 | 手工验证上传、轮询、失败重试、移动端 |
| 安全渗透 | 课程设计范围 | 至少验证目录穿越、超大 body、伪造 metrics |
| 历史接口鉴权 | 当前设计为公开 | 公网部署时加口令/管理员鉴权 |

## 9. 测试结论

1. 后端接口契约完整：正常路径、异常分支、历史查询、超时失败均有覆盖。
2. SQLite 与 JSON 两条存储路径行为一致。
3. 关键降级策略有效：LLM 失败不影响 analyze 返回；生成失败不伪造效果图。
4. 算法合成测试通过，但真实准确率/模型质量仍需补测。
5. 测试脚本可直接在 CI 中运行；建议把 `node tests/api.test.mjs` 加入 `package.json` 的 `test:api`，并与 `npm test` 串联。

## 10. 复现清单

```bash
# 1. 克隆/进入项目
cd Artificial-Intellgence-Image

# 2. 算法测试
npm test

# 3. 接口测试（无需 .env / 无需 API Key）
node tests/api.test.mjs

# 4. 手工启动
copy .env.example .env
# 填入 SF_API_KEY；可选 ACCESS_CODE
npm start
# 浏览器打开 http://localhost:5173
```
