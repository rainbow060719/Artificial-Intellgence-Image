# 人脸图像增强模块（enhance.js）

> 课程设计分工：**图像增强与预处理**。交付物是一个零依赖、纯浏览器端的前端模块，
> 负责把人脸照片变成「光照稳定、朝向稳定、构图稳定」的图，再交给多模态模型做脸型分析与发型推荐。

项目仓库：<https://github.com/rainbow060719/Artificial-Intellgence-Image>

---

## 1. 这个模块解决什么问题

上游链路的原始流程是「用户传图 → 直接丢给多模态模型」。实测有两个硬伤：

1. **光照不可控**：宿舍暖光、逆光、夜景自拍会让模型把「肤色」说成「偏黄/发黑」，进而影响它对
   脸型和发型适配度的判断（同一个人的两张不同光线照片，模型给出的脸型标签会不一样）。
2. **朝向与构图不可控**：歪头、脸偏、离镜头远近不一，模型每次看到的「脸占比」都不同。
   发型推荐还特别依赖发际线、鬓角、发量轮廓——裁得太紧会把头发切掉，结论就失去依据。

所以本模块做两件事：

* **光度归一化**：去噪 → 白平衡 → CLAHE 局部对比度 → Gamma 校正 → USM 锐化，把亮度/色彩/清晰度拉到同一档；
* **几何归一化**：检测脸（外接椭圆 + 滚转角），做相似变换对齐到固定构图（默认 512×640 的半身取景，
  保留头发），并回写 5 个关键点，供前端画框、后端校验。

全部在浏览器里用 Canvas + 原生数组完成，**零依赖、零上传、可离线**，首次处理约 200 ms。

---

## 2. 文件结构

```
enhance/
├── public/enhance.js        ← 唯一需要并进项目的文件（IIFE，挂 window.FaceEnhance）
├── demo.html                ← 独立演示页：原图 vs 增强后并排、算子链耗时、参数理由表
├── docs/
│   ├── PARAMS.md            ← 18 个算子参数 + 默认值 + 可选范围 + 选择理由（由 gen_params.mjs 生成）
│   └── INTEGRATION.md       ← 并进上游 app.js 的具体步骤
├── REPORT.md / REPORT.docx  ← 课程设计报告（设计、参数理由、20 图实验、性能、前端展示）
├── tools/
│   ├── test_enhance.mjs     ← 39 条单元断言（node tools/test_enhance.mjs）
│   ├── stability_eval.mjs   ← 20 张图关键点稳定性实验（产出 results/stability.*）
│   ├── make_testset.py      ← 生成 20 张合成测试脸（含真值关键点）
│   └── gen_params.mjs       ← 从代码里的 PARAMS 元数据生成 PARAMS.md
├── testset/                 ← 20 张测试图（preview/*.png）+ cases.json（真值关键点）
└── results/                 ← stability.{json,csv,md}、demo_shot.png
```

> `public/enhance.js` 是自包含的，拷到任何页面用 `<script src="public/enhance.js"></script>` 引入即可；
> 不依赖构建工具、不依赖 MediaPipe、不依赖任何 CDN。

---

## 3. 快速跑起来

### 只看效果（不需要 API Key、不需要 npm）

```bash
# 直接双击打开也行，但用本地静态服务更接近真实环境
npx serve face-enhance        # 或 python -m http.server 8000 --directory face-enhance
# 浏览器打开 http://localhost:3000/demo.html   （serve）或 http://localhost:8000/demo.html
```

演示页支持：拖拽/选择图片、切换预设、开关人脸对齐、调工作分辨率、看每个算子的耗时与参数、
下载增强结果。也可以直接带图打开：

```
demo.html?img=testset/preview/face_01.png
```

> 如果用 `file://` 直接打开，浏览器会因为 canvas 跨域（tainted）拒绝读像素。
> 要么起本地服务，要么用带 `--allow-file-access-from-files` 的 Chrome/Edge：
> `msedge --allow-file-access-from-files file:///.../demo.html`

### 跑单元测试与实验

```bash
# 首次跑实验前（testset/ 已随包提供；若被清掉可重新生成，需 numpy + Pillow）
python tools/make_testset.py     # 生成 testset/raw、testset/preview、cases.json
node tools/test_enhance.mjs      # 39 通过 / 0 失败
node tools/stability_eval.mjs    # 生成 results/stability.{json,csv,md}
node tools/gen_params.mjs        # 重新生成 docs/PARAMS.md
```

---

## 4. API

### 4.1 主入口

```js
const out = FaceEnhance.enhance(source, {
  preset: 'auto',            // auto | natural | lowlight | noisy | soft
  align: true,               // 是否做人脸对齐（无脸时自动跳过）
  landmarks: null,           // 可选：外部 5 点 [[x,y]×5]，传了就不再用内置检测
  overrides: { 'sharpen.amount': 0.4 },  // 按参数 id 覆盖
});
```

返回：

```js
{
  surface,        // { data: Uint8ClampedArray(RGBA), width, height }  增强后的图
  source,         // { width, height }                                 原图尺寸
  params,         // 实际生效的 18 个参数
  preset, presetName,
  steps,          // 每个算子的 { id, label, params, ms, note }，可直接渲染成耗时表
  stats,          // { gammaApplied, sigmaN, medianLuma, skinFrac, ... }
  face,           // 检测到的脸（未对齐时也有），null 表示无脸
  aligned,        // { transform, size: [w,h], landmarks } 或 null
  timingsMs,      // 总耗时
  warnings,       // 例如「图片很大，已降分辨率」
}
```

`surface` 是普通对象，不是 ImageData；用 `FaceEnhance.toCanvas(surface)` 转成 canvas，
或 `FaceEnhance.toDataURL(surface)` 转成上传用的 dataURL。
对比图直接调 `FaceEnhance.renderCompare(beforeSurface, out.surface)` 就能拿到并排 canvas。

### 4.2 其它导出

| 导出 | 说明 |
|---|---|
| `enhanceSync` | 同 `enhance`（当前实现是同步的，命名保留以兼容异步调用） |
| `detectFace(surface)` | 返回 `{ cx, cy, rx, ry, roll, rollSource, confidence, fallback, skinFrac, eyeScore }` |
| `align(surface, landmarks, opts)` | 单独做对齐，`opts = { width, height, eyeLine, eyeDist, framing }` |
| `landmarksFromMediaPipe(lm, w, h)` | 把 MediaPipe 478 点（归一化坐标）转成本模块要的 5 点 `[[x,y]×5]` |
| `fromImage(img)` | Image / Canvas / ImageBitmap → `surface`（同尺寸，不改分辨率） |
| `toCanvas(surface)` | `surface` → canvas（可直接挂到页面） |
| `toDataURL(surface, type, quality)` | `surface` → dataURL（默认 `image/jpeg`, 0.92），用于上传 |
| `renderCompare(before, after, opts)` | 生成「原图 vs 增强后」并排对比 canvas（后端不用自己拼图） |
| `PARAMS` / `PRESETS` / `VERSION` | 参数元数据（含中文理由）、预设、版本号 |

### 4.3 预设

| 预设 | 适用 | 和 auto 的差别 |
|---|---|---|
| `auto` | 默认 | 按噪声估计、亮度、色温自动开关子算子 |
| `normal` | 已经拍得不错的照片 | 关掉中值滤波与白平衡，尽量不改原貌 |
| `lowlight` | 夜景、室内暖光 | 中值强制开、σr 升到 26、γ 上限放到 2.0、CLAHE clip 2.6 |
| `backlit` | 逆光、窗外强光 | CLAHE clip 3.0、mix 0.9、γ 上限 2.2，把暗部拉回来 |
| `fast` | 预览/低端机 | 工作分辨率降到 512、关中值、CLAHE mix 0.7 |

---

## 5. 算法链与参数（完整表见 docs/PARAMS.md）

| # | 算子 | 关键参数 | 一句话理由 |
|---|---|---|---|
| 1 | 降采样 | `maxSide=768` | 3000×4000 原图直接双边滤波要 30 s+，压到长边 768 后约 120 ms，脸型判断要的轮廓精度已经足够 |
| 2 | 噪声估计 | — | 用中值绝对偏差估 σn，决定后面是否开中值、双边 σr 给多大 |
| 3 | 中值滤波（高噪才开） | 3×3，σn>8 触发 | 压椒盐噪声；高斯噪声下几乎无损 |
| 4 | 双边滤波 | `radius=2, σs=1.6, σr=18` | 5×5 窗口压掉 2–3 px 噪点，又不会把 2 px 宽的眼线、唇线抹平 |
| 5 | 灰度世界白平衡 | `strength=0.4` | 校正暖光偏黄，保留 60% 原始色温，避免「死白」 |
| 6 | CLAHE | `tiles=8, clip=2.2, mix=0.8` | 8×8 块在 768 图上每块 96×96，统计量约 9k 像素足够稳；clip 2.2 不倒出「塑料反光」 |
| 7 | Gamma 校正 | `target=0.48, clamp=[0.55,1.9]` | 按中位亮度自动解 γ；0.48 给高光留余量，避免额头截断 |
| 8 | 人脸对齐 | `512×640, eyeLine=0.3835, eyeDist=0.30, framing=portrait` | ArcFace 标准构图保证脸占比稳定；portrait 再保留发际线/鬓角，发型判断需要头发 |
| 9 | USM 锐化（最后） | `amount=0.55, radius=1.1, threshold=2` | 补回重采样造成的发虚；放在对齐之后，因为旋转缩放本身会软化边缘 |

单张 720×960 的实测耗时（Edge，工作分辨率 768）：

```
降采样 11 ms · 噪声估计 0 ms · 双边滤波 83 ms · 白平衡 4 ms
CLAHE 14 ms · Gamma 2 ms · 对齐 43 ms · USM 15 ms · 合计 186 ms
```

双边滤波占了 45%，是唯一的性能瓶颈；如果要更快，可以把 radius 降到 1（约 30 ms），
但 2–3 px 噪点会残留，夜景图不划算。

---

## 6. 20 张图关键点稳定性实验（结论）

指标：NME = 5 点平均定位误差 ÷ 双眼间距（越小越稳）。同一坐标系下比较
「A 原图直接检测」与「B 只在原图上做光度增强后再检测」，**不含对齐**——否则
「放大 2 倍」的影响会和「增强是否稳定关键点」混在一起。

| 方案 | NME 均值 | 标准差 | 中位数 | 检出率 |
|---|---|---|---|---|
| A 原图 | 20.7% | 26.3% | 11.8% | 90% |
| B 增强后 | **11.4%** | **5.9%** | **9.5%** | **100%** |

分组看，收益集中在难图上：

| 分组 | n | NME A | NME B | 检出 A | 检出 B |
|---|---|---|---|---|---|
| normal | 4 | 11.9% | 13.0% | 100% | 100% |
| lowlight | 4 | 30.0% | 8.0% | 75% | 100% |
| noisy | 4 | 9.2% | 12.7% | 100% | 100% |
| blurry | 4 | 10.5% | 6.7% | 100% | 100% |
| small | 2 | 73.9% | 16.2% | 50% | 100% |
| large | 2 | 9.6% | 16.9% | 100% | 100% |

对齐正确性：把真值 5 点送进对齐矩阵，眼线残留角度 2.78°，眼距/画宽 0.316（目标 0.30）。

另补了一轮 **20 张真人照片**（课程组自备，`E:\桌面\人脸`）：同一批照片用生产检测器
MediaPipe 在原图与「只光度增强」图上各测一次，关键点平均漂移 **0.39%** 眼距（最大 0.61%），
滚转漂移 0.09°（最大 0.25°），最大单点位移 2.6 px。说明增强不扰动几何，逐图见
`results/mp_stability.md`，文件名清单见 `results/photo_credits.md`。

**要注意的负面结果**：normal/noisy/large 三组里有个别图变差（face_01 位置 10.1%→13.9%，
face_10 roll 0.05°→15.4°，face_19 roll 0.14°→13.9°），原因是内置检测器靠「暗块」
找眼/眉，锐化后眉毛对比度上来，个别图上眉毛和眼睛被互换。这正说明：内置启发式检测器只适合
「没有 MediaPipe 时的兜底预览」，生产链路应当用上游已有的 478 点 MediaPipe 关键点——
用 MediaPipe 复检时漂移只有 0.39%，没有这个歧义。

完整的逐图数据在 `results/stability.md`（表格）与 `stability.json`（原始数值）。

---

## 7. 已知局限

* 内置人脸检测是**启发式**的（肤色掩膜 + 对称性 + 暗块找眼），不是训练出来的模型：
  侧脸、遮挡、戴帽子的照片会退化到 fallback（只做光度增强不做对齐），并在 `warnings` 里说明。
* 测试集是 20 张**合成人脸**（可控光照/噪声/模糊/尺度，带像素级真值），不是真人照；
  它能验证「增强是否让特征更稳」的趋势，但不能替代真实人脸的验收。
* 对齐默认 portrait 取景会保留较多背景；若要送人脸比对，传 `overrides: {'align.framing': 'face'}`。
* 全部处理在浏览器主线程，约 200 ms；如果要处理 4K 原图或批量，建议放到 Web Worker。

---

## 8. 与上游的对接

见 `docs/INTEGRATION.md`：核心只有三处——引入脚本、在 `run()` 拿到 MediaPipe 关键点后调
`FaceEnhance.enhance()`、把 `out.surface` 作为「送模型的图」并把 `out.aligned.landmarks`
画在预览上。
