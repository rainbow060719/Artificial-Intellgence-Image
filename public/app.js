/**
 * FaceFit · 面部肖像室
 * 前端主程序：照片舞台 / 增强对比 / 分割掩膜 / 推荐 / 异步生成 / 摄像头。
 *
 * 设计约束：
 * - /enhance.js 与 /segment.js 由其他同学负责，当前可能不存在；
 *   这里先探测再动态 import，缺失时降级到浏览器预览。
 * - 所有来自 LLM / 服务端的文本都走 textContent 或 DOM API，不拼 innerHTML。
 */

import { FaceLandmarker, FilesetResolver } from '/vendor/mediapipe/vision_bundle.mjs';
import { analyzeLandmarks, FACE_TYPES, FACE_OVAL, LM } from '/shared/faceShape.js';

const $ = (id) => document.getElementById(id);

/** hidden 属性与 .hidden 类必须同步，否则初始 class 会把元素永久压住。 */
function setHidden(id, hidden) {
  const node = typeof id === 'string' ? $(id) : id;
  if (!node) return;
  node.hidden = hidden;
  node.classList.toggle('hidden', hidden);
}
const MAX_SIDE = 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MIN_IMAGE_SIDE = 320;
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const state = {
  landmarker: null,
  modelLoading: false,
  modelReady: false,
  session: 0,
  busy: false,
  view: 'original',
  viewTouched: false,
  sourceCanvas: null,
  originalCanvas: null,
  imageDataUrl: '',
  genImageDataUrl: '',
  landmarks: null,
  analysis: null,
  analysisId: null,
  recommendations: [],
  selected: null,
  selectedIndex: -1,
  hairstyles: [],
  gender: '',
  enhanceModule: null,
  segmentModule: null,
  enhancement: null,
  masks: null,
  maskOpacity: 55,
  gen: {
    taskId: null,
    payload: null,
    rec: null,
    phase: 'idle',
    progress: 0,
    realProgress: false,
    queuePosition: null,
    startedAt: 0,
    pollTimer: null,
    tickTimer: null,
    networkErrors: 0,
    token: 0,
  },
  camera: {
    stream: null,
    facing: 'user',
    countdownTimer: null,
    capturedBlob: null,
  },
  history: {
    kind: 'all',
    token: 0,
    loading: false,
    detailOpen: false,
  },
  accessResolve: null,
  accessOpen: false,
};

/* =========================================================
   Boot
   ========================================================= */

boot();

async function boot() {
  initMotion();
  bindEvents();
  setStep(1);
  setView('original');
  updateDetectInfo('等待照片');
  loadHealth();
  loadHairstyles();
  loadOptionalModules();
  await initLandmarker();
}

function initMotion() {
  document.documentElement.classList.add('js');

  const revealItems = [...document.querySelectorAll('[data-reveal]')];
  if (!('IntersectionObserver' in window)) {
    revealItems.forEach((item) => item.classList.add('is-visible'));
  } else {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    }, { threshold: 0.15, rootMargin: '0px 0px -6% 0px' });
    revealItems.forEach((item) => observer.observe(item));
  }

  let progress = document.querySelector('.scroll-progress');
  if (!progress) {
    progress = document.createElement('div');
    progress.className = 'scroll-progress';
    progress.setAttribute('aria-hidden', 'true');
    progress.append(document.createElement('span'));
    document.body.append(progress);
  }

  let ticking = false;
  const updateProgress = () => {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const value = max > 0 ? Math.min(100, Math.max(0, (window.scrollY / max) * 100)) : 0;
    progress.style.setProperty('--scroll-progress', value.toFixed(2));
    ticking = false;
  };

  const requestProgress = () => {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(updateProgress);
  };

  window.addEventListener('scroll', requestProgress, { passive: true });
  window.addEventListener('resize', requestProgress, { passive: true });
  window.requestAnimationFrame(updateProgress);
}

function bindEvents() {
  $('pickPhotoBtn').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) handleFile(file);
    event.target.value = '';
  });

  $('dropzone').addEventListener('click', () => $('fileInput').click());
  $('dropzone').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      $('fileInput').click();
    }
  });

  for (const target of [$('stageShell'), $('dropzone')]) {
    target.addEventListener('dragover', (event) => {
      event.preventDefault();
      $('dropzone').classList.add('is-dragover');
    });
    target.addEventListener('dragleave', () => $('dropzone').classList.remove('is-dragover'));
    target.addEventListener('drop', (event) => {
      event.preventDefault();
      $('dropzone').classList.remove('is-dragover');
      const file = event.dataTransfer?.files?.[0];
      if (file) handleFile(file);
    });
  }

  $('resetBtn').addEventListener('click', () => resetAll());
  $('modelRetryBtn').addEventListener('click', () => initLandmarker(true));
  $('cameraOpenBtn').addEventListener('click', openCamera);

  document.querySelectorAll('#genderOptions .gender-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#genderOptions .gender-option').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-checked', String(active));
      });
      state.gender = btn.dataset.gender || '';
    });
  });

  document.querySelectorAll('.view-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.viewTouched = true;
      setView(tab.dataset.view);
    });
  });

  $('compareRange').addEventListener('input', (event) => {
    setSplit('canvasFrame', event.target.value);
  });
  $('maskOpacity').addEventListener('input', (event) => {
    state.maskOpacity = Number(event.target.value);
    renderMask();
  });

  $('recommendRetryBtn').addEventListener('click', () => requestRecommendation(state.session));
  $('retryBtn').addEventListener('click', retryGeneration);
  $('regenBtn').addEventListener('click', () => {
    if (state.selected) startGenerate(state.selected);
  });
  $('genBackBtn').addEventListener('click', () => {
    scrollToElement($('recommendSection'));
  });

  $('resultRange').addEventListener('input', (event) => {
    setSplit('resultFrame', event.target.value);
  });

  $('accessForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const value = $('accessInput').value.trim();
    if (!value) {
      $('accessError').textContent = '请输入访问口令。';
      $('accessError').classList.remove('hidden');
      $('accessInput').focus();
      return;
    }
    closeAccessDialog(value);
  });
  $('accessCancel').addEventListener('click', () => closeAccessDialog(''));
  $('accessDialog').addEventListener('cancel', (event) => {
    event.preventDefault();
    closeAccessDialog('');
  });

  $('historyOpenBtn').addEventListener('click', openHistory);
  $('historyCloseBtn').addEventListener('click', closeHistory);
  $('historyRefreshBtn').addEventListener('click', () => loadHistory(state.history.kind));
  $('historyBackBtn').addEventListener('click', showHistoryList);
  document.querySelectorAll('[data-history-kind]').forEach((tab) => {
    tab.addEventListener('click', () => {
      if (state.history.loading) return;
      setHistoryKind(tab.dataset.historyKind);
      loadHistory(tab.dataset.historyKind);
    });
  });
  $('historyDialog').addEventListener('cancel', (event) => {
    event.preventDefault();
    closeHistory();
  });
  $('historyDialog').addEventListener('click', (event) => {
    if (event.target === $('historyDialog')) closeHistory();
  });

  $('cameraCloseBtn').addEventListener('click', closeCamera);
  $('cameraSwitchBtn').addEventListener('click', switchCamera);
  $('cameraShootBtn').addEventListener('click', startCountdown);
  $('cameraUseBtn').addEventListener('click', useCameraPhoto);
  $('cameraRetakeBtn').addEventListener('click', retakeCameraPhoto);
  $('cameraDialog').addEventListener('cancel', (event) => {
    event.preventDefault();
    closeCamera();
  });
  $('cameraDialog').addEventListener('click', (event) => {
    if (event.target === $('cameraDialog')) closeCamera();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && $('cameraDialog').open) closeCamera();
  });

  window.addEventListener('resize', () => {
    fitStageFrame();
    fitResultFrame();
  });
}

/* =========================================================
   Model / service status
   ========================================================= */

async function initLandmarker(force = false) {
  if (state.modelLoading || (state.modelReady && !force)) return;
  state.modelLoading = true;
  $('modelRetryBtn').classList.add('hidden');
  setModelStatus('loading', '模型加载中');

  try {
    const vision = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    const options = {
      baseOptions: {
        modelAssetPath: '/models/face_landmarker.task',
        delegate: 'GPU',
      },
      runningMode: 'IMAGE',
      numFaces: 2,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: false,
    };

    try {
      state.landmarker = await FaceLandmarker.createFromOptions(vision, options);
    } catch (gpuError) {
      console.warn('[FaceFit] GPU 模型初始化失败，改用 CPU。', gpuError);
      options.baseOptions.delegate = 'CPU';
      state.landmarker = await FaceLandmarker.createFromOptions(vision, options);
    }
    state.modelReady = true;
    setModelStatus('ready', '模型已就绪');
  } catch (error) {
    console.error('[FaceFit] 人脸模型加载失败', error);
    setModelStatus('error', '模型加载失败');
    $('modelRetryBtn').classList.remove('hidden');
    showUploadAlert('人脸关键点模型没有加载成功。请确认本机服务已启动，或点击右上角重试。');
  } finally {
    state.modelLoading = false;
  }
}

function setModelStatus(kind, text) {
  const pill = $('modelPill');
  pill.dataset.state = kind;
  $('modelStatusText').textContent = text;
}

async function loadHealth() {
  try {
    const data = await apiGet('/api/health');
    if (!data.apiKeyConfigured) {
      showUploadAlert('服务端没有配置图像模型密钥，分析和推荐可能走本地兜底。');
    }
  } catch {
    // 健康检查失败不阻塞前端；真正的接口调用会给出具体错误。
  }
}

async function loadHairstyles() {
  try {
    const data = await apiGet('/api/hairstyles');
    state.hairstyles = Array.isArray(data.hairstyles) ? data.hairstyles : [];
  } catch {
    state.hairstyles = [];
  }
}

async function loadOptionalModules() {
  const [enhance, segment] = await Promise.allSettled([
    importIfPresent('/enhance.js'),
    importIfPresent('/segment.js'),
  ]);
  if (enhance.status === 'fulfilled' && enhance.value) state.enhanceModule = enhance.value;
  if (segment.status === 'fulfilled' && segment.value) state.segmentModule = segment.value;
}

/** 同组模块由其他同学维护，可能还没合并；探测失败时静默走本地兜底。 */
async function importIfPresent(url) {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) return null;
    return await import(url);
  } catch {
    return null;
  }
}

/* =========================================================
   File intake
   ========================================================= */

async function handleFile(file) {
  if (state.busy) return;
  clearUploadAlert();

  if (!ACCEPTED_TYPES.has(file.type)) {
    showUploadAlert('这张文件的格式不在支持范围内。请选择 JPG、PNG 或 WebP。');
    return;
  }
  if (file.size > MAX_FILE_BYTES) {
    showUploadAlert('照片超过 10MB。请压缩后再试，或直接用摄像头拍一张。');
    return;
  }
  if (!state.modelReady) {
    showUploadAlert('人脸模型还在加载，等右上角变成「模型已就绪」再选照片。');
    return;
  }

  const session = ++state.session;
  state.busy = true;
  $('pickPhotoBtn').disabled = true;
  $('cameraOpenBtn').disabled = true;

  try {
    const image = await loadImageFromFile(file);
    if (image.naturalWidth < MIN_IMAGE_SIDE || image.naturalHeight < MIN_IMAGE_SIDE) {
      throw new Error('照片分辨率太低了（短边至少 320px），换一张更清楚的吧。');
    }

    const originalCanvas = toCanvas(image);
    if (session !== state.session) return;

    resetAnalysisState();
    state.originalCanvas = originalCanvas;
    state.sourceCanvas = originalCanvas;
    state.imageDataUrl = originalCanvas.toDataURL('image/jpeg', 0.9);
    // 生成效果图用全构图原图：对齐图是 512×640 的脸部裁剪，
    // 交给图像编辑模型会丢失头发与肩部上下文，出图构图也跟着变差。
    state.genImageDataUrl = state.imageDataUrl;
    showStage();
    updateDetectInfo('正在增强与检测人脸…');
    setBusyState(true);

    // 先增强并对齐，再用增强图做关键点检测、分析和生成；对齐失败时自动退回原图。
    // 用 MediaPipe 的 478 点先算一次五点在原图上的位置，喂给增强模块做对齐，
    // 避免 enhance.js 内置低分辨率检测器把 roll 估反、把好照片转歪。
    const seedResult = state.landmarker.detect(originalCanvas);
    const seedFaces = seedResult.faceLandmarks || [];
    const enhancement = await prepareEnhancement(originalCanvas, {
      align: true,
      mediaPipeLandmarks: seedFaces[0] || null,
    });
    if (session !== state.session) return;

    let workingCanvas = originalCanvas;
    if (enhancement?.canvas) {
      workingCanvas = enhancement.canvas;
      state.enhancement = enhancement;
    }
    state.sourceCanvas = workingCanvas;
    state.imageDataUrl = workingCanvas.toDataURL('image/jpeg', 0.9);
    state.originalCanvas = letterboxCanvas(originalCanvas, workingCanvas.width, workingCanvas.height);
    showStage();

    // 让浏览器先把照片画出来，再做同步的关键点检测。
    await nextFrame();
    let result = state.landmarker.detect(workingCanvas);
    let faces = result.faceLandmarks || [];

    if (!faces.length && workingCanvas !== originalCanvas) {
      // 对齐裁切太紧时可能检测不到脸，退回原图不阻断分析。
      workingCanvas = originalCanvas;
      state.sourceCanvas = originalCanvas;
      state.originalCanvas = originalCanvas;
      state.imageDataUrl = originalCanvas.toDataURL('image/jpeg', 0.9);
      state.enhancement = null;
      showStage();
      result = state.landmarker.detect(originalCanvas);
      faces = result.faceLandmarks || [];
    }

    if (session !== state.session) return;

    if (faces.length === 0) {
      updateDetectInfo('未检测到人脸');
      showUploadAlert('没有找到清晰的正脸。请把脸放正、光线打亮，并让额头和下颌轮廓露出来。');
      return;
    }
    if (faces.length > 1) {
      updateDetectInfo('检测到多张人脸');
      showUploadAlert('画面里有不止一张脸。请只保留一个人，或换一张单人照。');
      return;
    }

    const landmarks = faces[0];
    state.landmarks = landmarks;
    state.analysis = analyzeLandmarks(landmarks, workingCanvas.width, workingCanvas.height);
    drawOverlay(landmarks, workingCanvas.width, workingCanvas.height);
    renderScore(state.analysis);
    setStep(2);
    updateDetectInfo(`已检测 478 个关键点 · ${workingCanvas.width}×${workingCanvas.height}`);
    if (state.enhancement) renderEnhanced();

    // 增强已经在上方完成；这里并行做分割和推荐，任何一个失败都不影响脸型报告。
    const segmentationJob = prepareSegmentation(workingCanvas, landmarks).then((resultMask) => {
      if (session !== state.session) return;
      if (resultMask) {
        state.masks = resultMask;
        renderMask();
        setViewTabEnabled('mask', true);
      }
    }).catch((error) => {
      console.warn('[FaceFit] 分割失败', error);
    });

    requestRecommendation(session);

    await Promise.allSettled([segmentationJob]);
    if (session === state.session) {
      setHidden('scoreSection', false);
      $('scoreSection').scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'start',
      });
    }
  } catch (error) {
    console.error('[FaceFit] 照片处理失败', error);
    showUploadAlert(error.message || '这张照片没有处理成功，请换一张再试。');
    updateDetectInfo('处理中断');
  } finally {
    if (session === state.session) {
      state.busy = false;
      $('pickPhotoBtn').disabled = false;
      $('cameraOpenBtn').disabled = false;
      setBusyState(false);
    }
  }
}

function showStage() {
  if (!state.sourceCanvas) return;
  setHidden('dropzone', true);
  setHidden('previewWrap', false);
  $('stageShell').classList.add('is-live');
  copyCanvas(state.sourceCanvas, $('previewCanvas'));
  if (state.originalCanvas) copyCanvas(state.originalCanvas, $('originalCanvas'));
  $('canvasFrame').style.setProperty('--split', '50');
  $('compareRange').value = '50';
  fitStageFrame();
}

function letterboxCanvas(source, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#0b0908';
  context.fillRect(0, 0, width, height);
  const scale = Math.min(width / source.width, height / source.height);
  const drawWidth = source.width * scale;
  const drawHeight = source.height * scale;
  context.drawImage(source, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  return canvas;
}

function setBusyState(isBusy) {
  $('stageShell').setAttribute('aria-busy', String(isBusy));
}

function resetAll() {
  state.session += 1;
  state.busy = false;
  stopCamera();
  stopGeneration();
  resetAnalysisState();
  state.sourceCanvas = null;
  state.originalCanvas = null;
  state.imageDataUrl = '';
  state.genImageDataUrl = '';
  state.landmarks = null;
  state.analysis = null;
  state.analysisId = null;
  state.enhancement = null;
  state.masks = null;
  state.viewTouched = false;

  setHidden('scoreSection', true);
  setHidden('recommendSection', true);
  setHidden('generateSection', true);
  setHidden('previewWrap', true);
  setHidden('dropzone', false);
  $('stageShell').classList.remove('is-live');
  $('compareRange').value = '50';
  $('compareRange').closest('.canvas-frame')?.style.setProperty('--split', '50');
  clearUploadAlert();
  setStep(1);
  setView('original');
  updateDetectInfo('等待照片');
  setBusyState(false);
  $('pickPhotoBtn').disabled = false;
  $('cameraOpenBtn').disabled = false;
}

function resetAnalysisState() {
  state.analysis = null;
  state.analysisId = null;
  state.recommendations = [];
  state.selected = null;
  state.selectedIndex = -1;
  state.enhancement = null;
  state.masks = null;
  state.viewTouched = false;

  setHidden('scoreSection', true);
  setHidden('recommendSection', true);
  setHidden('generateSection', true);
  setHidden('enhanceMeta', true);
  setHidden('maskControls', true);
  setViewTabEnabled('compare', false);
  setViewTabEnabled('mask', false);
  setView('original');
  stopGeneration();
}

/* =========================================================
   Canvas helpers
   ========================================================= */

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片无法读取，可能已损坏或格式不支持。'));
    };
    image.src = url;
  });
}

function toCanvas(image) {
  const ratio = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * ratio));
  const height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fffdf8';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

function copyCanvas(source, target) {
  target.width = source.width;
  target.height = source.height;
  const context = target.getContext('2d');
  context.clearRect(0, 0, target.width, target.height);
  context.drawImage(source, 0, 0);
}

function cloneCanvas(source) {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  canvas.getContext('2d').drawImage(source, 0, 0);
  return canvas;
}

function canvasFromAny(source, width, height) {
  return new Promise((resolve) => {
    if (!source) return resolve(null);

    // 分割模块返回 Uint8Array 掩膜（0 背景 / 255 前景），转成带 alpha 的画布。
    if (ArrayBuffer.isView(source) && source.length === width * height) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      const imageData = new ImageData(width, height);
      for (let i = 0; i < source.length; i += 1) {
        const value = source[i];
        imageData.data[i * 4] = 255;
        imageData.data[i * 4 + 1] = 255;
        imageData.data[i * 4 + 2] = 255;
        imageData.data[i * 4 + 3] = value;
      }
      context.putImageData(imageData, 0, 0);
      return resolve(canvas);
    }

    if (source instanceof HTMLCanvasElement) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      context.drawImage(source, 0, 0, width, height);
      return resolve(canvas);
    }

    if (source instanceof ImageData) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (source.width !== width || source.height !== height) {
        const temp = document.createElement('canvas');
        temp.width = source.width;
        temp.height = source.height;
        temp.getContext('2d').putImageData(source, 0, 0);
        context.drawImage(temp, 0, 0, width, height);
      } else {
        context.putImageData(source, 0, 0);
      }
      return resolve(canvas);
    }

    if (source instanceof ImageBitmap) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(source, 0, 0, width, height);
      return resolve(canvas);
    }

    if (source instanceof HTMLImageElement || typeof source === 'string') {
      const image = source instanceof HTMLImageElement ? source : new Image();
      const finish = () => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(image, 0, 0, width, height);
        resolve(canvas);
      };
      if (source instanceof HTMLImageElement && image.complete) return finish();
      image.onload = finish;
      image.onerror = () => resolve(null);
      if (typeof source === 'string') image.src = source;
      return;
    }

    resolve(null);
  });
}

function fitStageFrame() {
  if ($('previewWrap').hidden || !state.sourceCanvas) return;
  fitFrame($('stageCanvas'), $('canvasFrame'), state.sourceCanvas.width, state.sourceCanvas.height);
}

function fitResultFrame() {
  if ($('resultCompare').hidden) return;
  const image = $('genImage');
  const width = image.naturalWidth || 4;
  const height = image.naturalHeight || 5;
  fitFrame($('resultCompare'), $('resultFrame'), width, height, { bottom: 118, x: 44, top: 24 });
}

function fitFrame(container, frame, width, height, padding = {}) {
  const styles = getComputedStyle(container);
  const padX = padding.x ?? (parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight));
  const padTop = padding.top ?? parseFloat(styles.paddingTop);
  const padBottom = padding.bottom ?? parseFloat(styles.paddingBottom);
  const availableWidth = Math.max(1, container.clientWidth - padX);
  const availableHeight = Math.max(1, container.clientHeight - padTop - padBottom);
  const scale = Math.min(availableWidth / width, availableHeight / height);
  frame.style.width = `${Math.max(1, Math.floor(width * scale))}px`;
  frame.style.height = `${Math.max(1, Math.floor(height * scale))}px`;
}

/* =========================================================
   Score report
   ========================================================= */

function renderScore(analysis) {
  const { metrics, shape, score } = analysis;
  setHidden('scoreSection', false);

  $('scoreValue').textContent = String(score.total);
  $('scoreLevel').textContent = score.level;
  $('shapeName').textContent = shape.name;
  $('shapeConfidence').textContent = `匹配度 ${shape.confidence}% · 次选 ${shape.runnerUp.name} ${shape.runnerUp.score}%`;
  $('shapeDesc').textContent = shape.desc;

  const otherShapes = Object.entries(shape.scores)
    .filter(([key]) => key !== shape.type)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2);

  $('altShapes').replaceChildren();
  for (const [key, value] of otherShapes) {
    const chip = document.createElement('span');
    chip.className = 'alt-chip';
    chip.textContent = `${FACE_TYPES[key]?.name || key} `;
    const strong = document.createElement('b');
    strong.textContent = `${value}%`;
    chip.append(strong);
    $('altShapes').append(chip);
  }

  const circle = $('ringFg');
  const circumference = 2 * Math.PI * 54;
  circle.style.strokeDasharray = `${(score.total / 100) * circumference} ${circumference}`;

  const metricDefs = [
    { key: 'lengthWidthRatio', label: '脸长宽比', ideal: '1.30 – 1.45', min: 0.95, max: 1.85, format: (v) => v.toFixed(2) },
    { key: 'jawCheekRatio', label: '下颌 / 颧骨', ideal: '0.74 – 0.86', min: 0.55, max: 1.05, format: (v) => v.toFixed(2) },
    { key: 'foreheadCheekRatio', label: '额头 / 颧骨', ideal: '0.88 – 1.00', min: 0.65, max: 1.12, format: (v) => v.toFixed(2) },
    { key: 'jawAngle', label: '下颌角', unit: '°', ideal: '125 – 148', min: 90, max: 180, format: (v) => v.toFixed(1) },
    { key: 'symmetry', label: '左右对称度', ideal: '0.93 – 1.00', min: 0.78, max: 1, format: (v) => `${Math.round(v * 100)}%` },
    { key: 'lowerFaceRatio', label: '中下面部 / 颧骨', ideal: '参考值', min: 0.4, max: 1.1, format: (v) => v.toFixed(2) },
  ];

  const metricsGrid = $('metricsGrid');
  metricsGrid.replaceChildren();

  for (const def of metricDefs) {
    const value = Number(metrics[def.key]);
    const item = document.createElement('div');
    item.className = 'metric';

    const top = document.createElement('div');
    top.className = 'metric-top';
    const label = document.createElement('span');
    label.className = 'metric-label';
    label.textContent = def.label;

    const metricValue = document.createElement('span');
    metricValue.className = 'metric-value';
    metricValue.textContent = def.format(value);
    if (def.unit) {
      const unit = document.createElement('small');
      unit.textContent = def.unit;
      metricValue.append(unit);
    }
    top.append(label, metricValue);

    const foot = document.createElement('div');
    foot.className = 'metric-foot';
    const ideal = document.createElement('span');
    ideal.textContent = `理想 ${def.ideal}`;
    const weight = document.createElement('span');
    weight.textContent = `${score.breakdown.find((b) => b.key === def.key)?.weight ?? '—'} 分权重`;
    foot.append(ideal, weight);

    const bar = document.createElement('div');
    bar.className = 'metric-bar';
    const fill = document.createElement('span');
    const percent = Math.max(3, Math.min(100, ((value - def.min) / (def.max - def.min)) * 100));
    fill.style.width = `${percent}%`;
    bar.append(fill);

    item.append(top, foot, bar);
    metricsGrid.append(item);
  }

  const breakdown = $('breakdown');
  breakdown.replaceChildren();
  for (const item of score.breakdown) {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = item.label;
    const bar = document.createElement('span');
    bar.className = 'bar';
    const fill = document.createElement('span');
    fill.style.width = `${Math.min(100, (item.score / item.weight) * 100)}%`;
    bar.append(fill);
    const value = document.createElement('b');
    value.textContent = `${item.score}/${item.weight}`;
    row.append(label, bar, value);
    row.title = item.comment;
    breakdown.append(row);
  }
}

/* =========================================================
   Recommendations
   ========================================================= */

async function requestRecommendation(session) {
  if (!state.analysis || session !== state.session) return;

  setHidden('recommendSection', false);
  $('recommendError').classList.add('hidden');
  $('recLoading').classList.remove('hidden');
  $('recList').replaceChildren();
  $('recMeta').replaceChildren();
  $('recDescription').textContent = '';

  try {
    const data = await apiPost('/api/analyze', {
      metrics: state.analysis.metrics,
      shape: state.analysis.shape,
      score: state.analysis.score,
      image: state.imageDataUrl,
      gender: state.gender,
    });

    if (session !== state.session) return;
    state.analysisId = data.analysisId;
    state.recommendations = Array.isArray(data.recommendations) ? data.recommendations : [];
    renderRecommendations(data);
  } catch (error) {
    if (session !== state.session) return;
    console.error('[FaceFit] 推荐请求失败', error);
    $('recLoading').classList.add('hidden');
    $('recommendError').classList.remove('hidden');
    $('recommendErrorText').textContent = error.message || '推荐没有拿到。';
  }
}

function renderRecommendations(data) {
  $('recLoading').classList.add('hidden');
  $('recommendError').classList.add('hidden');
  $('recDescription').textContent = data.description || `根据${state.analysis.shape.name}的比例特征，挑了几款更顺眼的轮廓。`;

  const meta = $('recMeta');
  meta.replaceChildren();
  meta.append(makeBadge(`脸型 · ${state.analysis.shape.name}`, 'badge-accent'));
  meta.append(makeBadge(`推荐 ${state.recommendations.length} 款`));
  meta.append(makeBadge(data.source === 'llm' ? '大模型选型' : '本地规则兜底'));

  if (data.crossCheck?.faceType) {
    meta.append(makeBadge(`视觉复核 · ${FACE_TYPES[data.crossCheck.faceType]?.name || data.crossCheck.faceType}`));
  } else if (data.crossCheck?.error) {
    meta.append(makeBadge('视觉复核 · 未完成'));
  }

  const list = $('recList');
  list.replaceChildren();

  state.recommendations.forEach((rec, index) => {
    const card = document.createElement('article');
    card.className = 'rec-card';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `选择${rec.name}并生成效果图`);

    const rank = document.createElement('div');
    rank.className = 'rec-rank';
    rank.append(document.createTextNode(String(index + 1).padStart(2, '0')));
    const fit = document.createElement('span');
    fit.className = 'rec-fit';
    fit.textContent = `适配 ${state.analysis.shape.name}`;
    rank.append(fit);

    const title = document.createElement('h3');
    title.textContent = rec.name;

    const reason = document.createElement('p');
    reason.className = 'rec-reason';
    reason.textContent = rec.reason || '这款发型的轮廓更适合当前脸型比例。';

    const tags = document.createElement('div');
    tags.className = 'rec-tags';
    const library = state.hairstyles.find((item) => item.id === rec.id || item.name === rec.name);
    const suitKeys = Array.isArray(library?.suit) ? library.suit.slice(0, 3) : [];
    if (suitKeys.length) {
      for (const key of suitKeys) {
        const tag = document.createElement('span');
        tag.className = 'rec-tag';
        tag.textContent = FACE_TYPES[key]?.name || key;
        tags.append(tag);
      }
    } else {
      const tag = document.createElement('span');
      tag.className = 'rec-tag';
      tag.textContent = state.analysis.shape.name;
      tags.append(tag);
    }

    const styling = document.createElement('p');
    styling.className = 'rec-styling';
    styling.textContent = rec.styling ? `打理：${rec.styling}` : '';

    const cta = document.createElement('div');
    cta.className = 'rec-cta';
    cta.append(document.createTextNode('试这一款'));
    const arrow = document.createElement('span');
    arrow.textContent = '↗';
    cta.append(arrow);

    card.append(rank, title, reason, tags, styling, cta);
    card.addEventListener('click', () => selectRecommendation(rec, index));
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectRecommendation(rec, index);
      }
    });
    list.append(card);
  });

  const avoid = Array.isArray(data.avoid) ? data.avoid.slice(0, 3) : [];
  setHidden('avoidBlock', avoid.length === 0);
  $('avoidList').replaceChildren();
  for (const item of avoid) {
    const li = document.createElement('li');
    li.textContent = `${item.name}${item.reason ? ` · ${item.reason}` : ''}`;
    $('avoidList').append(li);
  }

  setStep(3);
}

function makeBadge(text, className = '') {
  const badge = document.createElement('span');
  badge.className = `badge ${className}`.trim();
  badge.textContent = text;
  return badge;
}

function selectRecommendation(rec, index) {
  state.selected = rec;
  state.selectedIndex = index;
  document.querySelectorAll('.rec-card').forEach((card, cardIndex) => {
    card.classList.toggle('is-selected', cardIndex === index);
  });
  startGenerate(rec);
}

/* =========================================================
   Enhancement adapter
   ========================================================= */

async function prepareEnhancement(canvas, options = {}) {
  const width = canvas.width;
  const height = canvas.height;

  // 组员模块 public/enhance.js 是 IIFE，挂 window.FaceEnhance，不是 ES module。
  // dynamic import 只负责执行脚本并让它挂上全局；真正调用走全局 API。
  if (!globalThis.FaceEnhance && !state.enhanceModule) {
    state.enhanceModule = await importIfPresent('/enhance.js');
  }
  const faceEnhance = globalThis.FaceEnhance;
  if (faceEnhance && typeof faceEnhance.enhance === 'function'
    && typeof faceEnhance.fromImage === 'function'
    && typeof faceEnhance.toCanvas === 'function') {
    try {
      const surface = faceEnhance.fromImage(canvas);
      const fivePoint = options.landmarks
        || (options.mediaPipeLandmarks && typeof faceEnhance.landmarksFromMediaPipe === 'function'
          ? faceEnhance.landmarksFromMediaPipe(options.mediaPipeLandmarks, width, height)
          : null);
      const result = faceEnhance.enhance(surface, {
        preset: 'auto',
        align: options.align !== false,
        landmarks: fivePoint,
      });
      const enhanced = faceEnhance.toCanvas(result.surface);
      return {
        canvas: enhanced,
        steps: (result.steps || []).map((step) => ({
          label: step.label || step.id || '增强算子',
          value: step.note || (Number.isFinite(step.ms) && step.ms > 0 ? `${Math.round(step.ms)}ms` : ''),
          reason: step.note || '',
        })),
        source: 'module',
        meta: result.stats || null,
      };
    } catch (error) {
      console.warn('[FaceFit] enhance.js 调用失败，使用浏览器预览。', error);
    }
  }

  const moduleFunction = state.enhanceModule?.enhanceCanvas
    || state.enhanceModule?.enhanceImage
    || state.enhanceModule?.default;

  if (typeof moduleFunction === 'function') {
    try {
      const result = await moduleFunction(cloneCanvas(canvas));
      const output = result?.canvas || result?.image || result;
      const normalized = await canvasFromAny(output, width, height);
      if (normalized) {
        return {
          canvas: normalized,
          steps: Array.isArray(result?.steps) ? result.steps : [],
          source: 'module',
        };
      }
    } catch (error) {
      console.warn('[FaceFit] enhance.js 调用失败，使用浏览器预览。', error);
    }
  }

  return {
    canvas: previewEnhance(canvas),
    steps: [
      { label: '对比度', value: '+6%' },
      { label: '饱和度', value: '+4%' },
      { label: '亮度', value: '+2%' },
    ],
    source: 'preview',
  };
}

function previewEnhance(canvas) {
  const output = document.createElement('canvas');
  output.width = canvas.width;
  output.height = canvas.height;
  const context = output.getContext('2d');
  context.filter = 'contrast(1.06) saturate(1.04) brightness(1.02)';
  context.drawImage(canvas, 0, 0);
  context.filter = 'none';
  return output;
}

function renderEnhanced() {
  const enhancement = state.enhancement;
  if (!enhancement) return;

  copyCanvas(enhancement.canvas, $('enhancedCanvas'));
  setViewTabEnabled('compare', true);

  setHidden('enhanceMeta', false);
  $('enhanceState').textContent = `增强链路 · ${enhancement.steps.length || 1} 个算子`;
  $('enhanceSource').textContent = enhancement.source === 'module' ? '本地增强模块' : '浏览器预览';

  const steps = $('enhanceSteps');
  steps.replaceChildren();
  const list = enhancement.steps.length ? enhancement.steps : ['已生成增强图'];
  for (const step of list) {
    const li = document.createElement('li');
    if (typeof step === 'string') {
      li.textContent = step;
    } else {
      li.textContent = [step.label, step.value].filter(Boolean).join(' · ') || '增强算子';
      if (step.reason) li.title = step.reason;
    }
    steps.append(li);
  }

  if (!state.viewTouched) setView('compare');
}

/* =========================================================
   Segmentation adapter
   ========================================================= */

async function prepareSegmentation(canvas, landmarks) {
  const width = canvas.width;
  const height = canvas.height;

  const moduleFunction = state.segmentModule?.segmentHair
    || state.segmentModule?.segment
    || state.segmentModule?.default;

  if (typeof moduleFunction === 'function') {
    try {
      const result = await moduleFunction(cloneCanvas(canvas));
      const hair = await canvasFromAny(result?.hair || result?.hairMask || result?.hair_masks, width, height);
      const face = await canvasFromAny(result?.face || result?.faceMask || result?.face_mask, width, height);
      if (hair || face) {
        return {
          hair: hair ? await tintMask(hair, '#E0A24B') : null,
          face: face ? await tintMask(face, '#67B9AE') : null,
          hairMask: hair || null,
          faceMask: face || null,
          source: 'module',
        };
      }
    } catch (error) {
      console.warn('[FaceFit] segment.js 调用失败，使用关键点近似。', error);
    }
  }

  const approximate = approximateMasks(landmarks, width, height);
  return {
    hair: await tintMask(approximate.hair, '#E0A24B'),
    face: await tintMask(approximate.face, '#67B9AE'),
    hairMask: approximate.hair,
    faceMask: approximate.face,
    source: 'approx',
  };
}

function approximateMasks(landmarks, width, height) {
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = width;
  faceCanvas.height = height;
  const faceContext = faceCanvas.getContext('2d');
  const points = FACE_OVAL.map((index) => ({
    x: landmarks[index].x * width,
    y: landmarks[index].y * height,
  }));

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const faceWidth = maxX - minX;
  const faceHeight = maxY - minY;

  drawPolygon(faceContext, points);
  faceContext.fillStyle = '#ffffff';
  faceContext.fill();

  const hairCanvas = document.createElement('canvas');
  hairCanvas.width = width;
  hairCanvas.height = height;
  const hairContext = hairCanvas.getContext('2d');
  const left = Math.max(0, minX - faceWidth * 0.3);
  const right = Math.min(width, maxX + faceWidth * 0.3);
  const top = Math.max(0, minY - faceHeight * 0.34);
  const bottom = Math.min(height, minY + faceHeight * 0.36);

  hairContext.fillStyle = '#ffffff';
  hairContext.fillRect(left, top, right - left, bottom - top);
  hairContext.globalCompositeOperation = 'destination-out';
  drawPolygon(hairContext, points);
  hairContext.fillStyle = '#ffffff';
  hairContext.fill();
  hairContext.globalCompositeOperation = 'source-over';

  return { face: faceCanvas, hair: hairCanvas };
}

function drawPolygon(context, points) {
  context.beginPath();
  points.forEach((point, index) => {
    if (index === 0) context.moveTo(point.x, point.y);
    else context.lineTo(point.x, point.y);
  });
  context.closePath();
}

async function tintMask(source, color) {
  const width = source.width;
  const height = source.height;
  const input = document.createElement('canvas');
  input.width = width;
  input.height = height;
  const inputContext = input.getContext('2d');
  inputContext.drawImage(source, 0, 0, width, height);

  const imageData = inputContext.getImageData(0, 0, width, height);
  const data = imageData.data;
  let alphaMin = 255;
  let alphaMax = 0;
  let lumMin = 255;
  let lumMax = 0;

  for (let i = 0; i < data.length; i += 4 * 37) {
    const alpha = data[i + 3];
    const lum = (data[i] + data[i + 1] + data[i + 2]) / 3;
    alphaMin = Math.min(alphaMin, alpha);
    alphaMax = Math.max(alphaMax, alpha);
    lumMin = Math.min(lumMin, lum);
    lumMax = Math.max(lumMax, lum);
  }

  const useAlpha = alphaMax - alphaMin > 18;
  const useLuminance = !useAlpha && lumMax - lumMin > 18;
  const rgb = hexToRgb(color);

  for (let i = 0; i < data.length; i += 4) {
    let alpha;
    if (useAlpha) alpha = data[i + 3];
    else if (useLuminance) alpha = (data[i] + data[i + 1] + data[i + 2]) / 3;
    else alpha = lumMax > 160 ? 255 : 0;
    data[i] = rgb.r;
    data[i + 1] = rgb.g;
    data[i + 2] = rgb.b;
    data[i + 3] = alpha;
  }

  inputContext.putImageData(imageData, 0, 0);
  return input;
}

function hexToRgb(hex) {
  const normalized = hex.replace('#', '');
  return {
    r: parseInt(normalized.slice(0, 2), 16),
    g: parseInt(normalized.slice(2, 4), 16),
    b: parseInt(normalized.slice(4, 6), 16),
  };
}

function renderMask() {
  if (!state.masks || !state.sourceCanvas) return;
  const canvas = $('maskCanvas');
  canvas.width = state.sourceCanvas.width;
  canvas.height = state.sourceCanvas.height;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.globalAlpha = state.maskOpacity / 100;
  if (state.masks.hair) context.drawImage(state.masks.hair, 0, 0, canvas.width, canvas.height);
  if (state.masks.face) context.drawImage(state.masks.face, 0, 0, canvas.width, canvas.height);
  context.globalAlpha = 1;
  $('maskSource').textContent = state.masks.source === 'module' ? '本地分割模块' : '关键点近似';
}

function drawOverlay(landmarks, width, height) {
  const canvas = $('overlayCanvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, width, height);

  const scale = Math.max(0.85, width / 720);
  context.strokeStyle = 'rgba(255, 253, 248, 0.72)';
  context.lineWidth = 1.3 * scale;
  context.beginPath();
  FACE_OVAL.forEach((index, i) => {
    const point = landmarks[index];
    const x = point.x * width;
    const y = point.y * height;
    if (i === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.closePath();
  context.stroke();

  context.fillStyle = 'rgba(255, 253, 248, 0.42)';
  for (const point of landmarks) {
    context.beginPath();
    context.arc(point.x * width, point.y * height, 0.75 * scale, 0, Math.PI * 2);
    context.fill();
  }

  const keyPoints = [LM.foreheadTop, LM.chin, LM.cheekL, LM.cheekR, LM.foreheadL, LM.foreheadR, LM.jawL, LM.jawR, LM.noseTip];
  context.fillStyle = '#d9674f';
  for (const index of keyPoints) {
    const point = landmarks[index];
    context.beginPath();
    context.arc(point.x * width, point.y * height, 2.7 * scale, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = 'rgba(255, 253, 248, 0.9)';
    context.lineWidth = 1 * scale;
    context.stroke();
  }
}

/* =========================================================
   Stage view switching
   ========================================================= */

function setView(view) {
  if (!view) return;
  if (view === 'compare' && !state.enhancement) return;
  if (view === 'mask' && !state.masks) return;

  if (['original', 'compare', 'landmarks', 'mask'].includes(view)) {
    state.view = view;
  }

  document.querySelectorAll('.view-tab').forEach((tab) => {
    const active = tab.dataset.view === view;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });

  const showCompare = view === 'compare';
  setHidden('previewCanvas', showCompare);
  setHidden('originalCanvas', !showCompare);
  setHidden('enhancedCanvas', !showCompare);
  setHidden('overlayCanvas', view !== 'landmarks');
  setHidden('maskCanvas', view !== 'mask');

  setHidden('compareRange', !showCompare);
  setHidden('compareHandle', !showCompare);
  setHidden('compareBefore', !showCompare);
  setHidden('compareAfter', !showCompare);

  setHidden('enhanceMeta', !(showCompare && state.enhancement));
  setHidden('maskControls', !(view === 'mask' && state.masks));
}

function setViewTabEnabled(view, enabled) {
  const tab = document.querySelector(`.view-tab[data-view="${view}"]`);
  if (!tab) return;
  tab.disabled = !enabled;
  if (!enabled && state.view === view) setView('original');
}

function setSplit(frameId, value) {
  const frame = $(frameId);
  if (!frame) return;
  const split = Math.max(0, Math.min(100, Number(value)));
  frame.style.setProperty('--split', String(split));
  const range = frame.querySelector('.compare-range');
  if (range && Number(range.value) !== split) range.value = String(split);
}

function setStep(step) {
  document.querySelectorAll('.flow-step').forEach((item) => {
    const index = Number(item.dataset.step);
    item.classList.toggle('is-done', index < step);
    item.classList.toggle('is-active', index === step);
  });
  $('flowFill').style.width = `${((step - 1) / 3) * 100}%`;
}

function updateDetectInfo(text) {
  $('detectInfo').textContent = text;
}

/* =========================================================
   Generation
   ========================================================= */

async function startGenerate(rec) {
  const genImage = state.genImageDataUrl || state.imageDataUrl;
  if (!genImage || !state.analysis) {
    showUploadAlert('还没有可用的照片，先上传一张。');
    return;
  }

  state.selected = rec;
  state.gen.payload = {
    analysisId: state.analysisId,
    image: genImage,
    hairstyleName: rec.name,
    hairstylePrompt: rec.prompt || rec.name,
    shapeName: state.analysis.shape.name,
  };
  state.gen.rec = rec;
  state.gen.token += 1;
  const token = state.gen.token;

  setHidden('generateSection', false);
  resetGenerationUI();

  $('genStage').classList.add('has-photo');
  $('genBackdrop').src = genImage;
  setHidden('genPlaceholder', true);
  setHidden('genProcessing', false);
  setHidden('genError', true);
  $('genStatus').textContent = '提交任务';
  $('genStage').dataset.phase = 'submit';
  setGenPhase('submit');
  setGenProgress(3);
  $('genElapsed').textContent = '00:00';
  $('genEstimate').textContent = '预计 40–120 秒';
  setStep(4);
  scrollToElement($('generateSection'));

  try {
    const data = await apiPost('/api/generate', state.gen.payload);
    if (token !== state.gen.token) return;
    beginTask(data);
  } catch (error) {
    if (token !== state.gen.token) return;
    failGeneration(error.message || '任务没有提交成功。');
  }
}

function beginTask(data) {
  state.gen.taskId = data.taskId;
  state.gen.phase = data.status || 'queued';
  state.gen.startedAt = Date.now();
  state.gen.networkErrors = 0;
  state.gen.realProgress = true;
  state.gen.queuePosition = data.queuePosition ?? null;
  state.gen.progress = Number.isFinite(Number(data.progress)) ? Number(data.progress) : 0;
  setGenPhase('queue');
  $('genStatus').textContent = state.gen.queuePosition ? `排队中 · 第 ${state.gen.queuePosition} 位` : '排队中';
  $('genStage').dataset.phase = 'queued';
  setGenProgress(state.gen.progress);
  startGenTicker();
  schedulePoll(900);
}

function startGenTicker() {
  stopGenTicker();
  state.gen.tickTimer = window.setInterval(() => {
    updateEstimatedProgress();
  }, 500);
}

function stopGenTicker() {
  if (state.gen.tickTimer) {
    window.clearInterval(state.gen.tickTimer);
    state.gen.tickTimer = null;
  }
}

function updateEstimatedProgress() {
  if (!state.gen.startedAt || state.gen.phase === 'done') return;
  const elapsedSeconds = (Date.now() - state.gen.startedAt) / 1000;
  $('genElapsed').textContent = formatElapsed(elapsedSeconds);

  // 服务端返回真实 progress 时不再按时间猜数，只在超时后追加提示。
  if (state.gen.realProgress) {
    if (elapsedSeconds > 95 && state.gen.phase !== 'done') {
      $('genEstimate').textContent = '比预期久一些 · 服务端仍在处理';
    }
    return;
  }

  let progress = state.gen.progress;
  if (state.gen.phase === 'queued') progress = Math.min(27, 10 + elapsedSeconds * 0.45);
  if (state.gen.phase === 'running' || state.gen.phase === 'save') {
    progress = Math.min(94, 30 + (elapsedSeconds / 120) * 64);
  }
  if (progress > state.gen.progress) {
    state.gen.progress = progress;
    setGenProgress(progress);
  }
  if (elapsedSeconds > 95 && state.gen.phase !== 'done') {
    $('genEstimate').textContent = '比预期久一些 · 仍在处理';
  }
}

function applyTaskProgress(data) {
  if (Number.isFinite(Number(data.progress))) {
    state.gen.realProgress = true;
    state.gen.progress = Math.max(0, Math.min(100, Number(data.progress)));
    setGenProgress(state.gen.progress);
  }
  if (Number.isFinite(Number(data.queuePosition)) && Number(data.queuePosition) > 0) {
    state.gen.queuePosition = Number(data.queuePosition);
    $('genEstimate').textContent = `队列第 ${state.gen.queuePosition} 位 · 预计 40–120 秒`;
  } else if (data.queuePosition === null) {
    state.gen.queuePosition = null;
  }
  const phase = data.phase || data.status;
  if (phase === 'prepare' || phase === 'queued') setGenPhase(phase === 'queued' ? 'queue' : 'render');
  else if (phase === 'request' || phase === 'retry') setGenPhase('render');
  else if (phase === 'download' || phase === 'save') setGenPhase('save');
}

function schedulePoll(delay = 2000) {
  if (state.gen.pollTimer) window.clearTimeout(state.gen.pollTimer);
  state.gen.pollTimer = window.setTimeout(pollTask, delay);
}

async function pollTask() {
  if (!state.gen.taskId) return;
  try {
    const data = await apiGet(`/api/generate/${encodeURIComponent(state.gen.taskId)}`);
    state.gen.networkErrors = 0;
    applyTaskProgress(data);

    if (data.status === 'queued') {
      state.gen.phase = 'queued';
      $('genStatus').textContent = data.queuePosition ? `排队中 · 第 ${data.queuePosition} 位` : '排队中';
      $('genStage').dataset.phase = 'queued';
      setGenPhase('queue');
      schedulePoll(2200);
      return;
    }

    if (data.status === 'running') {
      state.gen.phase = 'running';
      $('genStatus').textContent = {
        prepare: '准备图像',
        request: '提交模型',
        retry: '切换备用模型',
        download: '下载结果',
      }[data.phase] || '绘制发型';
      $('genStage').dataset.phase = 'running';
      setGenPhase(data.phase === 'download' ? 'save' : 'render');
      schedulePoll(2000);
      return;
    }

    if (data.status === 'done') {
      finishGeneration(data);
      return;
    }

    if (data.status === 'failed') {
      failGeneration(data.error || '图像模型没有返回结果。');
      return;
    }

    schedulePoll(2200);
  } catch (error) {
    state.gen.networkErrors += 1;
    if (state.gen.networkErrors <= 3) {
      $('genStatus').textContent = '网络波动 · 正在重试';
      schedulePoll(2600);
      return;
    }
    failGeneration(`连续几次没有连上生成服务：${error.message}`);
  }
}

function classifyHairStyle(rec) {
  const text = `${rec?.id || ''} ${rec?.name || ''}`.toLowerCase();
  if (/long|wave|layer/.test(text)) return 'long';
  if (/bob/.test(text)) return 'bob';
  if (/pixie/.test(text)) return 'pixie';
  if (/bangs|curtain/.test(text)) return 'bangs';
  if (/slick|back/.test(text)) return 'slick';
  if (/volume|high/.test(text)) return 'volume';
  return 'short';
}

function shadeRgb([r, g, b], factor) {
  return `rgb(${Math.max(0, Math.min(255, Math.round(r * factor)))}, ${Math.max(0, Math.min(255, Math.round(g * factor)))}, ${Math.max(0, Math.min(255, Math.round(b * factor)))})`;
}

function sampleMaskColor(mask, width, height) {
  if (!mask) return null;
  const sample = document.createElement('canvas');
  sample.width = Math.max(1, Math.min(width, 256));
  sample.height = Math.max(1, Math.min(height, 256));
  const context = sample.getContext('2d');
  context.drawImage(mask, 0, 0, sample.width, sample.height);
  const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let i = 0; i < pixels.length; i += 16) {
    if (pixels[i + 3] < 128) continue;
    r += pixels[i];
    g += pixels[i + 1];
    b += pixels[i + 2];
    count += 1;
  }
  if (!count) return null;
  return [r / count, g / count, b / count];
}

function faceBoxFromLandmarks(landmarks, width, height) {
  const points = FACE_OVAL.map((index) => ({
    x: landmarks[index].x * width,
    y: landmarks[index].y * height,
  }));
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    points,
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) / 2,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function drawHairLayer(width, height, landmarks, rec, masks) {
  const box = faceBoxFromLandmarks(landmarks, width, height);
  const style = classifyHairStyle(rec);
  const baseColor = sampleMaskColor(masks?.hairMask, width, height) || [54, 38, 30];
  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  const context = layer.getContext('2d');
  const { minX, maxX, minY, cx, width: faceWidth, height: faceHeight } = box;
  const side = faceWidth * (style === 'long' ? 0.34 : style === 'bob' ? 0.28 : 0.22);
  const left = minX - side;
  const right = maxX + side;
  const top = minY - faceHeight * (style === 'volume' ? 0.55 : 0.43);
  const temple = minY + faceHeight * 0.17;
  const bottom = style === 'long'
    ? Math.min(height, minY + faceHeight * 1.55)
    : style === 'bob'
      ? Math.min(height, minY + faceHeight * 0.72)
      : Math.min(height, minY + faceHeight * 0.48);

  const gradient = context.createLinearGradient(0, top, 0, bottom);
  gradient.addColorStop(0, shadeRgb(baseColor, 1.3));
  gradient.addColorStop(0.38, shadeRgb(baseColor, 1.02));
  gradient.addColorStop(1, shadeRgb(baseColor, 0.48));
  context.fillStyle = gradient;
  context.beginPath();
  context.moveTo(left, temple);
  context.bezierCurveTo(left - faceWidth * 0.12, top + faceHeight * 0.04, cx - faceWidth * 0.4, top, cx, top);
  context.bezierCurveTo(cx + faceWidth * 0.4, top, right + faceWidth * 0.12, top + faceHeight * 0.04, right, temple);
  context.bezierCurveTo(right + faceWidth * 0.18, minY + faceHeight * 0.38, right + faceWidth * 0.04, bottom, right - faceWidth * 0.08, bottom);
  context.lineTo(left + faceWidth * 0.08, bottom);
  context.bezierCurveTo(left - faceWidth * 0.04, bottom, left - faceWidth * 0.18, minY + faceHeight * 0.38, left, temple);
  context.closePath();
  context.fill();

  // 发丝纹理：只画在发型图层内部，不增加画面外的噪点。
  context.save();
  context.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 26; i += 1) {
    const offset = (i / 25 - 0.5) * faceWidth * 1.05;
    context.beginPath();
    context.moveTo(cx + offset * 0.35, top + faceHeight * 0.04);
    context.bezierCurveTo(cx + offset * 0.65, top + faceHeight * 0.3, cx + offset, bottom - faceHeight * 0.2, cx + offset * 0.92, bottom);
    context.strokeStyle = i % 3 === 0
      ? `rgba(255, 245, 225, ${0.09 + (i % 4) * 0.02})`
      : `rgba(0, 0, 0, ${0.08 + (i % 5) * 0.015})`;
    context.lineWidth = Math.max(1, faceWidth * 0.006);
    context.stroke();
  }
  context.restore();

  // 分割掩膜：用面部区域把发型图层从脸上切掉，保留额头外的头发。
  if (masks?.faceMask) {
    context.save();
    context.globalCompositeOperation = 'destination-out';
    context.drawImage(masks.faceMask, 0, 0, width, height);
    context.restore();
  }

  // 刘海单独叠在额头前，做出短刘海/八字刘海的差别。
  if (style === 'bangs') {
    context.save();
    context.globalAlpha = 0.9;
    context.fillStyle = shadeRgb(baseColor, 0.86);
    context.beginPath();
    context.moveTo(cx - faceWidth * 0.36, minY + faceHeight * 0.04);
    context.quadraticCurveTo(cx - faceWidth * 0.1, minY + faceHeight * 0.3, cx - faceWidth * 0.02, minY + faceHeight * 0.06);
    context.quadraticCurveTo(cx + faceWidth * 0.18, minY + faceHeight * 0.34, cx + faceWidth * 0.38, minY + faceHeight * 0.02);
    context.lineTo(cx + faceWidth * 0.2, minY - faceHeight * 0.08);
    context.lineTo(cx - faceWidth * 0.2, minY - faceHeight * 0.08);
    context.closePath();
    context.fill();
    context.restore();
  }

  return layer;
}

function buildLocalFallback(rec) {
  if (!state.sourceCanvas || !state.landmarks) return null;
  const width = state.sourceCanvas.width;
  const height = state.sourceCanvas.height;
  const masks = state.masks || approximateMasks(state.landmarks, width, height);
  const layer = drawHairLayer(width, height, state.landmarks, rec, masks);
  const output = cloneCanvas(state.sourceCanvas);
  const context = output.getContext('2d');
  context.save();
  context.globalAlpha = 0.94;
  context.drawImage(layer, 0, 0);
  context.restore();
  return {
    dataUrl: output.toDataURL('image/jpeg', 0.94),
    note: `本地合成预览 · ${rec?.name || '发型图层'} · 分割掩膜叠加`,
  };
}

function renderFallbackResult(fallback, message) {
  stopGenerationTimers();
  state.gen.phase = 'fallback';
  state.gen.progress = 100;
  setGenProgress(100);
  $('genStage').dataset.phase = 'fallback';
  $('genStatus').textContent = '本地合成预览';
  setHidden('genProcessing', true);
  setHidden('genPlaceholder', true);
  setHidden('genError', false);
  setHidden('resultCompare', false);
  setHidden('genResultActions', false);
  $('genErrorKicker').textContent = 'AI RENDER FAILED / LOCAL FALLBACK';
  $('genErrorTitle').textContent = '已启用本地兜底';
  $('genErrorText').textContent = message || '图像编辑模型没有返回结果，已用分割掩膜和发型图层合成一张预览。';
  $('genOriginalImage').src = state.imageDataUrl;
  $('genImage').src = fallback.dataUrl;
  $('downloadLink').href = fallback.dataUrl;
  $('downloadLink').download = `facefit-fallback-${state.selected?.name || 'look'}.jpg`;
  $('resultRange').value = '50';
  $('resultFrame').style.setProperty('--split', '50');
  $('genNote').textContent = `${fallback.note} · 非 AI 实拍效果，仅用于确认发型方向`;
  const fit = () => { fitResultFrame(); fitResultFrameSoon(); };
  $('genImage').addEventListener('load', fit, { once: true });
  $('genOriginalImage').addEventListener('load', fit, { once: true });
  fitResultFrameSoon();
  setStep(4);
}

function finishGeneration(data) {
  stopGenerationTimers();
  state.gen.phase = 'done';
  state.gen.realProgress = true;
  state.gen.progress = 100;
  setGenProgress(100);
  $('genStage').dataset.phase = 'done';
  $('genStatus').textContent = '已完成';
  setHidden('genProcessing', true);
  setHidden('genError', true);
  setHidden('genPlaceholder', true);
  setHidden('resultCompare', false);
  setHidden('genResultActions', false);

  $('genOriginalImage').src = state.genImageDataUrl || state.imageDataUrl;
  $('genImage').src = data.imageUrl;
  $('downloadLink').href = data.imageUrl;
  $('downloadLink').download = `facefit-${state.selected?.name || 'look'}.jpg`;
  $('resultRange').value = '50';
  $('resultFrame').style.setProperty('--split', '50');

  const noteParts = [];
  if (data.model) noteParts.push(`模型 ${data.model}`);
  if (data.note) noteParts.push(data.note);
  $('genNote').textContent = noteParts.join(' · ');

  const fit = () => {
    fitResultFrame();
    fitResultFrameSoon();
  };
  $('genImage').addEventListener('load', fit, { once: true });
  $('genOriginalImage').addEventListener('load', fit, { once: true });
  fitResultFrame();
  fitResultFrameSoon();
  setStep(4);
}

function fitResultFrameSoon() {
  window.requestAnimationFrame(() => window.requestAnimationFrame(fitResultFrame));
}

function failGeneration(message) {
  const fallback = state.gen.rec ? buildLocalFallback(state.gen.rec) : null;
  if (fallback) {
    renderFallbackResult(fallback, message);
    return;
  }

  stopGenerationTimers();
  state.gen.phase = 'failed';
  $('genStage').dataset.phase = 'failed';
  setHidden('genProcessing', true);
  setHidden('genPlaceholder', true);
  setHidden('resultCompare', true);
  setHidden('genResultActions', true);
  setHidden('genError', false);
  $('genErrorKicker').textContent = 'RENDER INTERRUPTED';
  $('genErrorTitle').textContent = '渲染中断';
  $('genErrorText').textContent = message;
}

function retryGeneration() {
  if (!state.gen.payload || !state.gen.rec) return;
  startGenerate(state.gen.rec);
}

function resetGenerationUI() {
  stopGenerationTimers();
  state.gen.taskId = null;
  state.gen.phase = 'idle';
  state.gen.progress = 0;
  state.gen.realProgress = false;
  state.gen.queuePosition = null;
  state.gen.startedAt = 0;
  $('genStage').dataset.phase = 'idle';
  setHidden('genProcessing', true);
  setHidden('genError', true);
  setHidden('resultCompare', true);
  setHidden('genResultActions', true);
  setHidden('genPlaceholder', false);
  $('genStatus').textContent = '准备中';
  $('genPercentNum').textContent = '0';
  $('genBarFill').style.width = '0%';
  $('genBar').setAttribute('aria-valuenow', '0');
  $('genElapsed').textContent = '00:00';
  $('genNote').textContent = '';
  $('genErrorKicker').textContent = 'RENDER INTERRUPTED';
  $('genErrorTitle').textContent = '渲染中断';
  $('resultFrame').style.setProperty('--split', '50');
  document.querySelectorAll('.gen-phases li').forEach((item) => {
    item.classList.remove('is-active', 'is-done');
  });
}

function stopGeneration() {
  state.gen.token += 1;
  resetGenerationUI();
  state.gen.payload = null;
  state.gen.rec = null;
  $('genStage').classList.remove('has-photo');
  if ($('genBackdrop')) $('genBackdrop').removeAttribute('src');
}

function stopGenerationTimers() {
  if (state.gen.pollTimer) {
    window.clearTimeout(state.gen.pollTimer);
    state.gen.pollTimer = null;
  }
  stopGenTicker();
}

function setGenPhase(phase) {
  const order = ['submit', 'queue', 'render', 'save'];
  const index = order.indexOf(phase);
  document.querySelectorAll('.gen-phases li').forEach((item) => {
    const itemIndex = order.indexOf(item.dataset.phase);
    item.classList.toggle('is-done', itemIndex < index);
    item.classList.toggle('is-active', itemIndex === index);
  });
}

function setGenProgress(progress) {
  const value = Math.max(0, Math.min(100, Math.round(progress)));
  $('genPercentNum').textContent = String(value);
  $('genBarFill').style.width = `${value}%`;
  $('genBar').setAttribute('aria-valuenow', String(value));
}

/* =========================================================
   Camera
   ========================================================= */

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    showUploadAlert('当前浏览器不支持摄像头取景。请改用「选择照片」上传一张。');
    return;
  }

  state.camera.facing = 'user';
  state.camera.capturedBlob = null;
  resetCameraUI();
  if (!$('cameraDialog').open) $('cameraDialog').showModal();

  try {
    await startCameraStream();
  } catch (error) {
    setCameraMessage(cameraErrorMessage(error));
  }
}

async function startCameraStream() {
  stopCameraStream();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: state.camera.facing },
      width: { ideal: 1280 },
      height: { ideal: 1280 },
    },
  });
  state.camera.stream = stream;
  const video = $('cameraVideo');
  video.srcObject = stream;
  video.classList.toggle('is-mirrored', state.camera.facing === 'user');
  await video.play().catch(() => {});
  $('cameraMessage').classList.add('hidden');
}

function cameraErrorMessage(error) {
  if (error.name === 'NotAllowedError') return '摄像头权限被拒绝。请在浏览器地址栏的权限设置里允许摄像头，再点一次。';
  if (error.name === 'NotFoundError') return '没有找到可用摄像头。请改用「选择照片」。';
  if (error.name === 'NotReadableError') return '摄像头被另一个应用占用了。关掉那个应用再试。';
  return '摄像头没有打开成功。可以换「选择照片」上传。';
}

async function switchCamera() {
  state.camera.facing = state.camera.facing === 'user' ? 'environment' : 'user';
  resetCameraUI();
  try {
    await startCameraStream();
  } catch (error) {
    setCameraMessage(cameraErrorMessage(error));
  }
}

function startCountdown() {
  if (state.camera.countdownTimer || state.camera.capturedBlob) return;
  let count = 3;
  $('cameraCountdown').textContent = String(count);
  $('cameraCountdown').classList.remove('hidden');
  $('cameraShootBtn').disabled = true;

  state.camera.countdownTimer = window.setInterval(() => {
    count -= 1;
    if (count <= 0) {
      window.clearInterval(state.camera.countdownTimer);
      state.camera.countdownTimer = null;
      $('cameraCountdown').classList.add('hidden');
      $('cameraShootBtn').disabled = false;
      captureCameraFrame();
      return;
    }
    $('cameraCountdown').textContent = String(count);
  }, 1000);
}

function captureCameraFrame() {
  const video = $('cameraVideo');
  if (!video.videoWidth || !video.videoHeight) return;

  const canvas = $('cameraCanvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const context = canvas.getContext('2d');
  if (state.camera.facing === 'user') {
    context.translate(canvas.width, 0);
    context.scale(-1, 1);
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  context.setTransform(1, 0, 0, 1, 0, 0);

  canvas.toBlob((blob) => {
    if (!blob) {
      setCameraMessage('这一帧没有拍到，请再试一次。');
      return;
    }
    state.camera.capturedBlob = blob;
    video.classList.add('hidden');
    canvas.classList.remove('hidden');
    $('cameraShootBtn').classList.add('hidden');
    $('cameraSwitchBtn').classList.add('hidden');
    $('cameraUseBtn').classList.remove('hidden');
    $('cameraRetakeBtn').classList.remove('hidden');
  }, 'image/jpeg', 0.92);
}

function useCameraPhoto() {
  if (!state.camera.capturedBlob) return;
  const blob = state.camera.capturedBlob;
  closeCamera();
  handleFile(new File([blob], 'camera-facefit.jpg', { type: 'image/jpeg' }));
}

function retakeCameraPhoto() {
  state.camera.capturedBlob = null;
  $('cameraCanvas').classList.add('hidden');
  $('cameraVideo').classList.remove('hidden');
  $('cameraShootBtn').classList.remove('hidden');
  $('cameraSwitchBtn').classList.remove('hidden');
  $('cameraUseBtn').classList.add('hidden');
  $('cameraRetakeBtn').classList.add('hidden');
}

function resetCameraUI() {
  state.camera.capturedBlob = null;
  if (state.camera.countdownTimer) {
    window.clearInterval(state.camera.countdownTimer);
    state.camera.countdownTimer = null;
  }
  $('cameraCountdown').classList.add('hidden');
  $('cameraVideo').classList.remove('hidden');
  $('cameraCanvas').classList.add('hidden');
  $('cameraShootBtn').classList.remove('hidden');
  $('cameraShootBtn').disabled = false;
  $('cameraSwitchBtn').classList.remove('hidden');
  $('cameraUseBtn').classList.add('hidden');
  $('cameraRetakeBtn').classList.add('hidden');
  $('cameraMessage').classList.add('hidden');
}

function setCameraMessage(text) {
  $('cameraMessage').textContent = text;
  $('cameraMessage').classList.remove('hidden');
}

function closeCamera() {
  stopCamera();
  if ($('cameraDialog').open) $('cameraDialog').close();
}

function stopCamera() {
  stopCameraStream();
  if (state.camera.countdownTimer) {
    window.clearInterval(state.camera.countdownTimer);
    state.camera.countdownTimer = null;
  }
  const video = $('cameraVideo');
  if (video) video.srcObject = null;
}

function stopCameraStream() {
  if (state.camera.stream) {
    for (const track of state.camera.stream.getTracks()) track.stop();
    state.camera.stream = null;
  }
}

/* =========================================================
   Access code dialog
   ========================================================= */

function askAccessCode() {
  return new Promise((resolve) => {
    state.accessResolve = resolve;
    $('accessError').classList.add('hidden');
    $('accessError').textContent = '';
    $('accessInput').value = '';
    if (!$('accessDialog').open) $('accessDialog').showModal();
    window.setTimeout(() => $('accessInput').focus(), 60);
  });
}

function closeAccessDialog(value) {
  if ($('accessDialog').open) $('accessDialog').close();
  const resolve = state.accessResolve;
  state.accessResolve = null;
  if (resolve) resolve(value);
}

/* =========================================================
   History
   ========================================================= */

function openHistory() {
  showHistoryList();
  setHistoryKind('all');
  if (!$('historyDialog').open) $('historyDialog').showModal();
  loadHistory('all');
}

function closeHistory() {
  state.history.token += 1;
  state.history.loading = false;
  if ($('historyDialog').open) $('historyDialog').close();
}

function setHistoryKind(kind) {
  state.history.kind = kind;
  document.querySelectorAll('[data-history-kind]').forEach((tab) => {
    const active = tab.dataset.historyKind === kind;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
}

function showHistoryList() {
  state.history.detailOpen = false;
  setHidden('historyList', false);
  setHidden('historyDetail', true);
  $('historyEmpty').classList.add('hidden');
}

async function loadHistory(kind = state.history.kind) {
  const token = ++state.history.token;
  state.history.loading = true;
  showHistoryList();
  $('historyStatus').textContent = '正在读取本机记录…';

  try {
    const data = await apiGet(`/api/history?kind=${encodeURIComponent(kind)}&limit=50&detail=1`);
    if (token !== state.history.token) return;

    const analyses = Array.isArray(data.analyses) ? data.analyses : [];
    const generations = Array.isArray(data.generations) ? data.generations : [];
    const items = [
      ...analyses.map((item) => ({ ...item, _kind: 'analysis' })),
      ...generations.map((item) => ({ ...item, _kind: 'generation' })),
    ].sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));

    renderHistoryItems(items);
    $('historyStatus').textContent = items.length
      ? `共 ${items.length} 条记录 · 保存在本机`
      : '没有匹配的记录';
  } catch (error) {
    if (token !== state.history.token) return;
    $('historyList').replaceChildren();
    $('historyEmpty').classList.add('hidden');
    $('historyStatus').textContent = error.message || '历史记录读取失败。';
  } finally {
    if (token === state.history.token) state.history.loading = false;
  }
}

function renderHistoryItems(items) {
  const list = $('historyList');
  const fragment = document.createDocumentFragment();

  for (const item of items) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'history-row';

    const date = document.createElement('span');
    date.className = 'history-date';
    date.textContent = formatHistoryDate(item.createdAtMs || item.createdAt);

    const main = document.createElement('span');
    main.className = 'history-main';
    const title = document.createElement('strong');
    const sub = document.createElement('small');

    if (item._kind === 'analysis') {
      title.textContent = `${item.faceTypeName || item.faceType || '脸型分析'} · ${item.totalScore ?? '—'} 分`;
      const src = item.recommendSrc === 'llm' ? 'AI 推荐' : '本地推荐';
      sub.textContent = `置信度 ${formatPercent(item.confidence)} · ${src}`;
    } else {
      title.textContent = `${item.hairstyleName || '发型效果图'} · ${historyStatusLabel(item.status)}`;
      sub.textContent = item.model ? `模型 ${item.model}` : '模型未记录';
    }

    main.append(title, sub);

    const badge = document.createElement('span');
    badge.className = 'history-badge';
    if (item._kind === 'generation' && item.status === 'done') badge.classList.add('is-done');
    if (item._kind === 'generation' && item.status === 'failed') badge.classList.add('is-failed');
    badge.textContent = item._kind === 'analysis' ? '分析' : '效果图';

    row.append(date, main, badge);
    row.addEventListener('click', () => openHistoryDetail(item._kind, item.id));
    fragment.append(row);
  }

  list.replaceChildren(fragment);
  list.classList.toggle('hidden', items.length === 0);
  $('historyEmpty').classList.toggle('hidden', items.length > 0);
}

async function openHistoryDetail(kind, id) {
  state.history.detailOpen = true;
  setHidden('historyList', true);
  $('historyEmpty').classList.add('hidden');
  setHidden('historyDetail', false);
  const body = $('historyDetailBody');
  body.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'history-detail-text';
  loading.textContent = '正在读取详情…';
  body.append(loading);

  try {
    const data = await apiGet(`/api/history/${encodeURIComponent(id)}?kind=${encodeURIComponent(kind === 'analysis' ? 'analyses' : 'generations')}`);
    if (!state.history.detailOpen) return;
    renderHistoryDetail(data.item || data.also?.item, kind);
  } catch (error) {
    body.replaceChildren();
    const message = document.createElement('p');
    message.className = 'history-detail-text';
    message.textContent = error.message || '详情读取失败。';
    body.append(message);
  }
}

function renderHistoryDetail(item, kind) {
  const body = $('historyDetailBody');
  body.replaceChildren();
  if (!item) return;

  const title = document.createElement('h3');
  const meta = document.createElement('p');
  meta.className = 'history-detail-meta';
  meta.textContent = formatHistoryDate(item.createdAtMs || item.createdAt);

  if (kind === 'analysis') {
    title.textContent = `${item.faceTypeName || item.faceType || '脸型分析'} · ${item.totalScore ?? '—'} 分`;
    body.append(title, meta, buildHistoryKv([
      ['置信度', formatPercent(item.confidence)],
      ['推荐来源', item.recommendSrc === 'llm' ? 'AI 推荐' : '本地推荐'],
      ['记录 ID', item.id],
    ]));

    const recs = item.recommendation?.recommendations;
    if (Array.isArray(recs) && recs.length) {
      const heading = document.createElement('p');
      heading.className = 'history-detail-meta';
      heading.style.marginTop = '20px';
      heading.textContent = '推荐发型';
      const list = document.createElement('ul');
      list.className = 'history-detail-recs';
      for (const rec of recs) {
        const li = document.createElement('li');
        const name = document.createElement('strong');
        name.textContent = rec.name || '未命名发型';
        li.append(name);
        if (rec.reason) li.append(document.createTextNode(` — ${rec.reason}`));
        list.append(li);
      }
      body.append(heading, list);
    }

    const metrics = item.metrics && typeof item.metrics === 'object' ? Object.entries(item.metrics) : [];
    if (metrics.length) {
      const heading = document.createElement('p');
      heading.className = 'history-detail-meta';
      heading.style.marginTop = '20px';
      heading.textContent = '关键指标';
      body.append(heading, buildHistoryKv(metrics.slice(0, 8).map(([key, value]) => [key, formatMetricValue(value)])));
    }
  } else {
    title.textContent = `${item.hairstyleName || '发型效果图'} · ${historyStatusLabel(item.status)}`;
    body.append(title, meta, buildHistoryKv([
      ['状态', historyStatusLabel(item.status)],
      ['模型', item.model || '未记录'],
      ['关联分析', item.analysisId || '—'],
    ]));

    if (item.imageUrl) {
      const image = document.createElement('img');
      image.className = 'history-detail-image';
      image.src = item.imageUrl;
      image.alt = `${item.hairstyleName || '发型'}效果图`;
      body.append(image);
    }
    if (item.note || item.error) {
      const text = document.createElement('p');
      text.className = 'history-detail-text';
      text.textContent = item.error || item.note;
      body.append(text);
    }
  }
}

function buildHistoryKv(entries) {
  const dl = document.createElement('dl');
  dl.className = 'history-kv';
  for (const [key, value] of entries) {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = key;
    const dd = document.createElement('dd');
    dd.textContent = value === null || value === undefined || value === '' ? '—' : String(value);
    row.append(dt, dd);
    dl.append(row);
  }
  return dl;
}

function historyStatusLabel(status) {
  return { done: '已完成', failed: '失败', running: '生成中', queued: '排队中', processing: '生成中' }[status] || status || '未知';
}

function formatPercent(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  const number = Number(value);
  return `${Number.isInteger(number) ? number : number.toFixed(1)}%`;
}

function formatMetricValue(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(3);
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function formatHistoryDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  const pad = (number) => String(number).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/* =========================================================
   API helpers
   ========================================================= */

async function apiGet(path) {
  const response = await fetch(path, { headers: { Accept: 'application/json' } });
  const data = await readJson(response);
  if (!response.ok) throw new Error(data?.error || `请求没有成功（${response.status}）`);
  return data;
}

async function apiPost(path, body, retried = false) {
  const code = sessionStorage.getItem('facefit-access-code') || '';
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(code ? { 'X-Access-Code': code } : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await readJson(response);

  if (response.status === 401 && data?.needCode) {
    if (retried) throw new Error('访问口令不正确。');
    const entered = await askAccessCode();
    if (!entered) throw new Error('没有输入访问口令，任务停在原地。');
    sessionStorage.setItem('facefit-access-code', entered);
    return apiPost(path, body, true);
  }

  if (!response.ok) throw new Error(data?.error || `请求没有成功（${response.status}）`);
  return data;
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 200) };
  }
}

/* =========================================================
   Small utilities
   ========================================================= */

function nextFrame() {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

function formatElapsed(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

function scrollToElement(element) {
  if (!element) return;
  const top = element.getBoundingClientRect().top + window.scrollY - 84;
  window.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function showUploadAlert(message) {
  $('uploadAlert').textContent = message;
  $('uploadAlert').classList.remove('hidden');
}

function clearUploadAlert() {
  $('uploadAlert').textContent = '';
  $('uploadAlert').classList.add('hidden');
}
