# FaceFit 文档中心

本目录是「后端 + 测试 + 文档」负责人的交付物，和代码一起提交到 `feature/backend-tests-docs` 分支。

## 1. 交付物

| 文件 | 内容 |
|---|---|
| [`docs/report/FaceFit-课程设计报告.docx`](report/FaceFit-课程设计报告.docx) | 课程设计报告（Word，可直接编辑） |
| [`docs/report/FaceFit-课程设计报告.md`](report/FaceFit-课程设计报告.md) | 报告的文字版（便于复制/改格式） |
| [`docs/diagrams.md`](diagrams.md) | 功能框图、主流程图、ER 图（Mermaid + PNG） |
| [`docs/api.md`](api.md) | 接口契约、历史查询参数、错误码、curl 示例 |
| [`docs/database.md`](database.md) | 表结构、DDL、索引、JSON 字段、降级方案 |
| [`docs/architecture.md`](architecture.md) | 系统设计、模块划分、关键决策、部署 |
| [`docs/free-api.md`](free-api.md) | 免费 API 调研、成本测算、三种落地方案 |
| [`docs/test-report.md`](test-report.md) | 测试策略、20 条接口用例、结果与未覆盖项 |
| [`docs/images/`](images/) | 报告插图（PNG） |
| [`docs/diagrams/`](diagrams/) | Mermaid 源文件 |
| [`docs/tools/build_diagrams.py`](tools/build_diagrams.py) | 重新生成插图 |
| [`docs/tools/build_report.py`](tools/build_report.py) | 重新生成 Word 报告 |
| [`tests/api.test.mjs`](../tests/api.test.mjs) | 接口测试（新增，20 条） |

## 2. 最常用的三条命令

```bash
# 脸型算法测试
npm test

# 接口测试（不需要 .env / 不需要 API Key）
node tests/api.test.mjs

# 启动服务
npm start
# http://localhost:5173
```

## 3. 代码改动

| 文件 | 改动 |
|---|---|
| `server/index.js` | 新增 `/api/history` 查询参数与 `/api/history/:id`；analyze 入参校验（NO_FACE/INVALID_ANALYSIS）；generate 参数与 analysisId 校验；错误码；静态目录穿越校验；健康检查补充存储类型 |
| `server/lib/store.js` | 新增 `queryAnalyses/queryGenerations/getAnalysis/getGeneration`；分页/筛选/排序；索引；JSON 降级保持一致；`FACE_FIT_DATA_DIR`/`FACE_FIT_STORE` 测试钩子 |
| `tests/api.test.mjs` | 新增：Mock 硅基流动 + 临时数据目录 + 20 条接口测试（analyze/generate/异常分支/history/JSON 降级） |
| `docs/*` | 新增设计图、API/数据库/测试/免费 API 文档、Word 报告 |

未改动其他同学负责的文件：`public/*`、`shared/faceShape.js`、`server/config.js`、`server/lib/prompts.js`、`server/lib/recommend.js`、`server/lib/generate.js`、`server/lib/siliconflow.js`、`package.json`、`README.md`。

## 4. 报告说明（重要）

仓库里**没有找到学校/学院的报告模板或“报告规范”文件**。因此 Word 报告按通用课程设计报告结构编写：

- 封面、摘要、目录、绪论、需求分析、总体设计、详细设计、系统实现、测试、成本与免费 API、总结、参考文献、附录；
- 其他模块（图像增强、分割、阈值校准、10×5 效果图评估、3 版提示词对比、前端滑动对比等）尚未在仓库中实现/提供数据，报告中用 **【待补充】** 明确标注，不编造实验结果；
- 如果学校有指定模板（封面/章节/字体/页边距），把模板发给后端负责人，替换 `docs/tools/build_report.py` 的样式即可重新生成。
- **目录是静态章节级目录**：页码由 `build_report.py` 生成时写入；如果增删章节/段落，请重新运行 `build_report.py`，并按需调整脚本中 `add_toc()` 的页码。

## 5. 重新生成插图/报告

```bash
# 插图：需要系统 Python + matplotlib
python docs/tools/build_diagrams.py

# Word 报告：使用 DSH 自带 Python（含 python-docx）
# 在 DSH 环境中运行：
#   <bundled python> docs/tools/build_report.py
```

`build_report.py` 里集中放了报告正文；改文字后重新运行即可覆盖 `docs/report/FaceFit-课程设计报告.docx`。

## 6. 已知风险（答辩前要处理）

1. **隐私文案不一致**：页面写“照片不上传第三方”，但 `/api/analyze` 和 `/api/generate` 会把 base64 照片发给硅基流动。建议改成“关键点与几何分析在本地完成；调用大模型时会将照片发送至模型服务商”，或在设置里提供“仅指标、不传照片”模式。
2. **历史接口默认公开**：`/api/history` 不校验口令；公网部署建议加鉴权。
3. **真实准确率未测**：合成用例 6/6 通过不代表真实照片准确率；需要 50–100 张标注样本校准。
4. **免费图像编辑不存在**：免费文生图不能保留本人脸；答辩时不要把它当“本人效果图”。
5. **`package.json` 未加 API 测试脚本**：避免与其他同学冲突；合并后可加 `"test:api": "node tests/api.test.mjs"`。
6. **模型 ID/价格会变**：以硅基流动/智谱实时页面为准；报告里的成本是估算。
