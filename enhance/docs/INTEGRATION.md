# 把增强模块并进上游工程（app.js）

上游链路（`public/app.js`）现在是：

```
选图 → toCanvas(img)（长边压到 1024）→ MediaPipe 478 点
     → analyzeLandmarks() 算指标 → drawOverlay() 画脸框
     → POST /api/analyze { metrics, shape, score, image } → 大模型 → 渲染推荐
```

要插的就是**两步**：在 MediaPipe 之前做光度增强，在 `analyzeLandmarks` 之后按关键点做对齐，
并把「送模型的图」换成对齐后的图。

## 1. 引入脚本

`public/index.html`，在 `app.js` 之前加一行：

```html
<script src="/enhance.js"></script>
<!-- 或者直接把 enhance.js 放到 public/ 下：<script src="/public/enhance.js"></script> -->
```

模块是 IIFE，会挂 `window.FaceEnhance`，不需要 `type="module"`。

## 2. 改 `handleFile()`

原来（`public/app.js` 第 324–357 行附近）：

```js
const clean = toCanvas(img);
const result = state.landmarker.detect(clean);
const landmarks = result?.faceLandmarks?.[0];
if (!landmarks) { ... }
const analysis = analyzeLandmarks(landmarks, clean.width, clean.height);
state.analysis = analysis;
drawOverlay($('previewCanvas'), clean, landmarks);
state.imageDataUrl = clean.toDataURL('image/jpeg', 0.92);   // 实际在更早处
await requestRecommendation();
```

改成：

```js
const clean = toCanvas(img);

// ① 光度增强：去噪/白平衡/CLAHE/Gamma，不做对齐，尺寸不变
//    在增强后的图上跑 MediaPipe，弱光/高噪图的关键点会明显更稳（见 REPORT.md 实验）
const ph = FaceEnhance.enhance(FaceEnhance.fromImage(clean), {
  preset: 'auto',
  align: false,
});
const phCanvas = FaceEnhance.toCanvas(ph.surface);

const result = state.landmarker.detect(phCanvas);
const landmarks = result?.faceLandmarks?.[0];
if (!landmarks) { ... }

// analyzeLandmarks 用的是「增强后」的坐标系，和 phCanvas 一致
const analysis = analyzeLandmarks(landmarks, phCanvas.width, phCanvas.height);
state.analysis = analysis;

// ② 几何对齐：478 点由模块自己抽成 5 点，再做相似变换，输出 512×640 半身图
//    framing: 'portrait' 保留发际线与鬓角（发型推荐要看头发）；要送人脸比对时改 'face'
const pts5 = FaceEnhance.landmarksFromMediaPipe(landmarks, phCanvas.width, phCanvas.height);
const full = FaceEnhance.enhance(FaceEnhance.fromImage(phCanvas), {
  preset: 'auto',
  align: true,
  landmarks: pts5,
  overrides: { 'align.framing': 'portrait' },
});

// ③ 画框：把 478 点用对齐矩阵映射到新图上
const M = full.aligned.transform.matrix;
const mapped = landmarks.map((p) => ({
  x: M[0] * p.x * phCanvas.width + M[1] * p.y * phCanvas.height + M[2],
  y: M[3] * p.x * phCanvas.width + M[4] * p.y * phCanvas.height + M[5],
  z: p.z,
}));
drawOverlay($('previewCanvas'), FaceEnhance.toCanvas(full.surface), mapped);

// ④ 送模型的图换成交配对之后的图（尺寸固定、base64 更小、结论更稳定）
state.imageDataUrl = FaceEnhance.toDataURL(full.surface, 'image/jpeg', 0.92);
await requestRecommendation();
```

> 对齐失败（侧脸/遮挡）时 `full.aligned` 会是 `null`，此时退回用 `ph` 的结果上传：
> `state.imageDataUrl = FaceEnhance.toDataURL(ph.surface)`。

## 3. 关于 5 点的取法

不用自己挑索引——模块已经封装好了：

```js
const pts5 = FaceEnhance.landmarksFromMediaPipe(landmarks, width, height);
// 内部按 MediaPipe 工具链的惯例取：左右眼中心、鼻尖、左右嘴角，
// 输出顺序固定为 [左眼, 右眼, 鼻尖, 左嘴角, 右嘴角]，与 align() 的约定一致。
```

它接受 478 点（归一化 x/y），内部会乘宽高换成像素坐标；传入点数不足 400 时返回 `null`，
`align()` 会退回到内置检测器。

## 4. 前端要展示「原图 vs 增强后」

`enhance()` 的返回里有 `steps`（每个算子的参数与耗时）和 `stats`（自动 Gamma、噪声 σ、
中位亮度、肤色占比、检测置信度），可以直接渲染成演示页那种卡片。
现成的实现见 `demo.html` 的 `drawStats()` 与 `drawSteps()`，拷过去即可。

## 5. 注意事项

* **不要**把 `enhance()` 放在 `toCanvas()` 之前：`toCanvas` 的 1024 长边限制是上传体积控制，
  增强模块自己会降到 768，先缩再增强更省时。
* MediaPipe 在「增强后」的图上跑，返回的坐标是**增强图坐标系**，与 `clean` 同尺寸，所以第 ③ 步
  映射时乘 `clean.width/height` 是对的。
* 对齐失败（没脸/侧脸）时 `full.aligned` 为 `null`，此时直接用 `ph` 的结果上传，不要抛错。
* 模块是纯函数式的，不持有全局状态，可以安全地在同一次上传里调用两次（光度一次、对齐一次）。
* 想省一次增强开销，可以把第一次的 `overrides` 传 `{'align.width': 512}` 之外不传，
  两次调用的光度结果是一样的（确定性算法），也可以把 `ph` 的结果缓存下来。
