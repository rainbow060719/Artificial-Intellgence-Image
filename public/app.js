/** FaceFit · 照片分析、发型推荐与效果预览。 */
import { apiGet, apiPost, loadResultUrl, releaseResultUrl } from './api.js';
import { composePreview } from './hair-preview.js';
import { prepareEnhancement, maskCanvas } from './processing.js';
import { FaceLandmarker, FilesetResolver } from '/vendor/mediapipe/vision_bundle.mjs';
import { analyzeLandmarks, FACE_TYPES, FACE_OVAL, LM } from '/shared/faceShape.js';

import { $, setHidden } from './dom.js';
import { initHistory } from './history.js';

const MAX_SIDE = 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MIN_IMAGE_SIDE = 320;
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const state = {
  landmarker: null,
  modelLoading: false,
  modelReady: false,
  session: 0,
  processing: null,
  recommendRequest: null,
  localPreview: false,
  segmentationStarted: false,
  view: 'original',
  sourceCanvas: null,
  originalCanvas: null,
  imageDataUrl: '',
  genImageDataUrl: '',
  landmarks: null,
  analysis: null,
  analysisId: null,
  recommendations: [],
  selected: null,
  hairstyles: [],
  gender: '',
  enhancement: null,
  masks: null,
  maskOpacity: 55,
  gen: {
    taskId: null,
    phase: 'idle',
    startedAt: 0,
    pollTimer: null,
    tickTimer: null,
    networkErrors: 0,
    token: 0,
  },
  camera: {
    stream: null,
    token: 0,
    facing: 'user',
    countdownTimer: null,
    capturedBlob: null,
  },
};

/* =========================================================
   Boot
   ========================================================= */

boot();

function boot() {
  initNavigation();
  bindEvents();
  updateStep();
  setView('original');
  updatePrivacy();
  state.healthTask = loadHealth();
  loadHairstyles();
  state.modelTask = initLandmarker();
}

function initNavigation() {
  for (const button of document.querySelectorAll('.flow-step')) {
    button.addEventListener('click', () => {
      const target = $(button.getAttribute('aria-controls'));
      if (button.dataset.step === '1' && state.analysis) {
        $('fileInput').click();
        return;
      }
      scrollToElement(target);
    });
  }
  // 在单选组与标签页中只保留一个 Tab 停靠点。
  for (const group of document.querySelectorAll('[role="radiogroup"], [role="tablist"]')) {
    for (const button of group.querySelectorAll('button')) {
      button.tabIndex = button.classList.contains('is-active') ? 0 : -1;
    }
    group.addEventListener('keydown', (event) => {
      const buttons = [...group.querySelectorAll('button:enabled')];
      const index = buttons.indexOf(event.target);
      if (index < 0) return;
      let next;
      switch (event.key) {
        case 'ArrowDown':
        case 'ArrowRight': next = (index + 1) % buttons.length; break;
        case 'ArrowUp':
        case 'ArrowLeft': next = (index + buttons.length - 1) % buttons.length; break;
        case 'Home': next = 0; break;
        case 'End': next = buttons.length - 1; break;
        default: return;
      }
      event.preventDefault();
      buttons[next].focus();
      buttons[next].click();
    });
  }
  new ResizeObserver(fitStageFrame).observe($('stageCanvas'));
  new ResizeObserver(fitResultFrame).observe($('resultCompare'));
  let scheduled = false;
  window.addEventListener('scroll', () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      updateStep();
    });
  }, { passive: true });
}

function updateStep() {
  const visible = (id) => !$(id).classList.contains('hidden');
  const reached = (id) => visible(id) && $(id).getBoundingClientRect().top < window.innerHeight * .42;
  const step = reached('generateSection') ? 4 : reached('recommendSection') ? 3 : visible('scoreSection') ? 2 : 1;
  for (const button of document.querySelectorAll('.flow-step')) {
    const active = Number(button.dataset.step) === step;
    button.classList.toggle('is-active', active);
    button.disabled = !visible(button.getAttribute('aria-controls'));
    if (active) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  }
}

function updatePrivacy() {
  const mode = $('localOnly');
  $('privacyHint').textContent = mode.checked
    ? (mode.disabled ? '未配置 AI 服务。' : '') + '只提交比例、评分和偏好，服务会保存分析与推荐。'
    : '选图后自动分析。照片会传至本服务和硅基流动，用于 AI 推荐与试发型。';
}

function invalidateRecommendations() {
  if (!state.analysis) return;
  state.recommendRequest?.abort();
  stopGeneration();
  state.analysisId = null;
  state.selected = null;
  state.recommendations = [];
  setHidden('recommendSection', true);
  setHidden('generateSection', true);
  $('showRecommendations').textContent = '更新发型推荐';
  updateStep();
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

  const stage = $('stageShell');
  stage.addEventListener('dragover', (event) => {
    event.preventDefault();
    stage.classList.add('is-dragover');
  });
  stage.addEventListener('dragleave', (event) => {
    if (!stage.contains(event.relatedTarget)) stage.classList.remove('is-dragover');
  });
  stage.addEventListener('drop', (event) => {
    event.preventDefault();
    stage.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });
  document.addEventListener('paste', (event) => {
    if (document.querySelector('dialog[open]') || event.target.closest?.('input[type="text"], textarea, [contenteditable]')) return;
    const file = [...(event.clipboardData?.files || [])].find((item) => item.type.startsWith('image/'));
    if (file) {
      event.preventDefault();
      handleFile(file);
    }
  });
  $('localOnly').addEventListener('change', () => {
    updatePrivacy();
    invalidateRecommendations();
  });
  $('showRecommendations').addEventListener('click', () => {
    if ($('recommendSection').hidden) requestRecommendation(state.session);
    scrollToElement($('recommendSection'));
  });
  $('resetBtn').addEventListener('click', () => {
    resetAll();
    $('pickPhotoBtn').focus();
  });
  $('modelRetryBtn').addEventListener('click', () => {
    clearUploadAlert();
    state.modelTask = initLandmarker(true);
  });
  $('cameraOpenBtn').addEventListener('click', openCamera);

  document.querySelectorAll('#genderOptions .gender-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#genderOptions .gender-option').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-checked', String(active));
        b.tabIndex = active ? 0 : -1;
      });
      if (state.gender === btn.dataset.gender) return;
      state.gender = btn.dataset.gender;
      invalidateRecommendations();
    });
  });

  document.querySelectorAll('.view-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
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
  $('regenBtn').addEventListener('click', retryGeneration);
  $('genBackBtn').addEventListener('click', () => {
    scrollToElement($('recommendSection'));
  });

  $('resultRange').addEventListener('input', (event) => {
    setSplit('resultFrame', event.target.value);
  });

  initHistory();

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
    const data = await apiGet('/api/health', AbortSignal.timeout(4000));
    if (!data.apiKeyConfigured) {
      $('localOnly').checked = true;
      $('localOnly').disabled = true;
      updatePrivacy();
    }
  } catch {
    // 无法确认服务能力时，默认不发送照片。
    $('localOnly').checked = true;
    updatePrivacy();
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

async function handleFile(file) {
  clearUploadAlert();
  if (!ACCEPTED_TYPES.has(file.type)) {
    showUploadAlert('请选择 JPG、PNG 或 WebP 照片。');
    return;
  }
  if (!file.size || file.size > MAX_FILE_BYTES) {
    showUploadAlert('文件为空或超过 10 MB，请换一张照片。');
    return;
  }
  resetAll();
  const session = state.session;
  state.processing = new AbortController();
  const { signal } = state.processing;
  setBusyState(true);
  scrollToElement($('uploadSection'));
  try {
    const image = await loadImageFromFile(file);
    signal.throwIfAborted();
    if (Math.min(image.naturalWidth, image.naturalHeight) < MIN_IMAGE_SIDE) {
      throw new Error('照片短边至少需要 320 像素，请换一张更清晰的照片。');
    }
    const original = toCanvas(image);
    state.originalCanvas = original;
    state.sourceCanvas = original;
    showStage();
    updateDetectInfo(state.modelReady ? '正在检测人脸…' : '正在等待人脸模型…');
    await state.modelTask;
    signal.throwIfAborted();
    if (!state.modelReady) throw new Error('模型加载失败。请点击上方重试，然后重新选图。');
    await nextFrame();
    signal.throwIfAborted();

    const seed = state.landmarker.detect(original).faceLandmarks || [];
    if (seed.length > 1) throw new Error('检测到多张人脸，请选择单人正面照。');
    updateDetectInfo('正在增强照片…');
    let enhancement;
    try {
      enhancement = await prepareEnhancement(original, seed[0], signal);
    } catch (error) {
      signal.throwIfAborted();
      console.warn('[FaceFit] 增强失败，使用原图', error);
    }
    signal.throwIfAborted();
    let faces = seed;
    if (enhancement) {
      faces = state.landmarker.detect(enhancement.canvas).faceLandmarks || [];
      if (faces.length) {
        state.enhancement = enhancement;
        state.sourceCanvas = enhancement.canvas;
      } else {
        faces = seed;
      }
    }
    if (!faces.length) throw new Error('未检测到清晰人脸。请正对镜头，露出额头和下颌。');
    if (faces.length > 1) throw new Error('检测到多张人脸，请选择单人正面照。');

    const working = state.sourceCanvas;
    state.landmarks = faces[0];
    state.analysis = analyzeLandmarks(faces[0], working.width, working.height);
    drawOverlay(faces[0], working.width, working.height);
    copyCanvas(working, $('previewCanvas'));
    setViewTabEnabled('landmarks', true);
    setViewTabEnabled('mask', true);
    if (state.enhancement) renderEnhanced();
    setView('landmarks');
    renderScore(state.analysis);
    updateDetectInfo(`已定位 ${faces[0].length} 个关键点`);
    updateStep();
    requestRecommendation(session);
  } catch (error) {
    if (signal.aborted) return;
    showUploadAlert(error.message || '照片处理失败，请重新选图。');
    updateDetectInfo('请重新选择照片');
  } finally {
    if (!signal.aborted) setBusyState(false);
  }
}

function showStage() {
  setHidden('dropzone', true);
  setHidden('previewWrap', false);
  $('stageShell').classList.add('is-live');
  copyCanvas(state.originalCanvas, $('previewCanvas'));
  setSplit('canvasFrame', 50);
  fitStageFrame();
}

function setBusyState(busy) {
  $('stageShell').setAttribute('aria-busy', String(busy));
}

function resetAll() {
  state.session++;
  state.processing?.abort();
  state.recommendRequest?.abort();
  state.recommendRequest = null;
  stopGeneration();
  Object.assign(state, {
    sourceCanvas: null, originalCanvas: null, imageDataUrl: '', genImageDataUrl: '',
    landmarks: null, analysis: null, analysisId: null, enhancement: null, masks: null,
    selected: null, recommendations: [], segmentationStarted: false, localPreview: false,
  });
  for (const id of ['scoreSection', 'recommendSection', 'generateSection', 'previewWrap', 'showRecommendations']) setHidden(id, true);
  for (const id of ['intro', 'dropzone', 'pickPhotoBtn', 'fileHint']) setHidden(id, false);
  $('stageShell').classList.remove('is-live');
  $('scoreDetails').open = false;
  $('recList').replaceChildren();
  for (const canvas of $('canvasFrame').querySelectorAll('canvas')) canvas.width = canvas.height = 1;
  setView('original');
  for (const view of ['landmarks', 'mask', 'compare']) setViewTabEnabled(view, false);
  clearUploadAlert();
  updateStep();
  updateDetectInfo('等待照片');
  setBusyState(false);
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
  // 照片画布用纯白垫底：透明 PNG/WebP 的透明区若填品牌暖白（#fffdf8），
  // 看起来就是“白底发黄”，还会被 toDataURL 烤进送给图像模型的 JPEG。
  context.fillStyle = '#ffffff';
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

function fitStageFrame() {
  if ($('previewWrap').hidden || !state.sourceCanvas) return;
  const source = state.view === 'original' ? state.originalCanvas : state.sourceCanvas;
  fitFrame($('stageCanvas'), $('canvasFrame'), source.width, source.height);
}

function fitResultFrame() {
  if ($('resultCompare').hidden) return;
  const image = $('genImage');
  const width = image.naturalWidth || 4;
  const height = image.naturalHeight || 5;
  fitFrame($('resultCompare'), $('resultFrame'), width, height);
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

function renderScore({ metrics, shape, score }) {
  for (const id of ['intro', 'pickPhotoBtn', 'fileHint']) setHidden(id, true);
  setHidden('scoreSection', false);
  setHidden('showRecommendations', false);
  $('scoreValue').textContent = String(score.total);
  $('shapeName').textContent = shape.name;
  $('shapeConfidence').textContent = `匹配度 ${shape.confidence}%`;
  $('shapeDesc').textContent = shape.desc;
  $('altShapes').textContent = '相近脸型  ' + Object.entries(shape.scores)
    .filter(([key]) => key !== shape.type)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([key, value]) => `${FACE_TYPES[key].name} ${value}%`)
    .join(' · ');
  const circumference = 2 * Math.PI * 64;
  $('ringFg').style.strokeDasharray = `${(score.total / 100) * circumference} ${circumference}`;

  const values = [
    ['脸长宽比', metrics.lengthWidthRatio.toFixed(2)],
    ['下颌宽 / 颧宽', metrics.jawCheekRatio.toFixed(2)],
    ['额宽 / 颧宽', metrics.foreheadCheekRatio.toFixed(2)],
    ['下颌角', metrics.jawAngle.toFixed(1) + '°'],
    ['左右对称度', Math.round(metrics.symmetry * 100) + '%'],
    ['中下脸高 / 颧宽', metrics.lowerFaceRatio.toFixed(2)],
  ];
  $('metricsGrid').replaceChildren(...values.map(([label, value]) => {
    const item = document.createElement('div');
    item.className = 'metric';
    const name = document.createElement('span');
    name.className = 'metric-label';
    name.textContent = label;
    const reading = document.createElement('span');
    reading.className = 'metric-value';
    reading.textContent = value;
    item.append(name, reading);
    return item;
  }));
  $('breakdown').replaceChildren(...score.breakdown.map((item) => {
    const row = document.createElement('li');
    const value = document.createElement('b');
    value.textContent = `${item.score}/${item.weight} 分`;
    const detail = document.createElement('small');
    detail.textContent = `参考范围 ${item.ideal}${item.unit} · ${item.comment}`;
    row.append(item.label, value, detail);
    return row;
  }));
}

/* =========================================================
   Recommendations
   ========================================================= */

async function requestRecommendation(session) {
  if (!state.analysis || session !== state.session) return;

  state.recommendRequest?.abort();
  state.recommendRequest = new AbortController();
  const { signal } = state.recommendRequest;
  $('showRecommendations').textContent = '查看发型推荐 ↓';
  setHidden('recommendSection', false);
  setHidden('avoidBlock', true);
  updateStep();
  $('recommendError').classList.add('hidden');
  $('recLoading').classList.remove('hidden');
  $('recList').replaceChildren();
  $('recMeta').replaceChildren();
  $('recDescription').textContent = '';

  try {
    await state.healthTask;
    signal.throwIfAborted();
    const localOnly = $('localOnly').checked;
    if (!localOnly) state.imageDataUrl ||= state.sourceCanvas.toDataURL('image/jpeg', .9);
    const data = await apiPost('/api/analyze', {
      metrics: state.analysis.metrics,
      shape: state.analysis.shape,
      score: state.analysis.score,
      image: localOnly ? null : state.imageDataUrl,
      localOnly,
      gender: state.gender,
    }, signal);

    if (signal.aborted) return;
    state.localPreview = localOnly || data.localPreview;
    state.analysisId = data.analysisId;
    state.recommendations = Array.isArray(data.recommendations) ? data.recommendations : [];
    renderRecommendations(data);
    $('showRecommendations').textContent = `查看 ${state.recommendations.length} 款推荐 ↓`;
  } catch (error) {
    if (signal.aborted) return;
    $('recLoading').classList.add('hidden');
    $('recommendError').classList.remove('hidden');
    $('recommendErrorText').textContent = error.message || '推荐没有拿到。';
  }
}

function renderRecommendations(data) {
  $('recLoading').classList.add('hidden');
  $('recommendError').classList.add('hidden');
  $('recDescription').textContent = data.description || '';

  const meta = $('recMeta');
  meta.replaceChildren();
  meta.append(makeBadge(`脸型 · ${state.analysis.shape.name}`, 'badge-accent'));
  meta.append(makeBadge(`推荐 ${state.recommendations.length} 款`));
  meta.append(makeBadge(data.source === 'llm' ? 'AI 推荐' : '发型库推荐'));
  $('recommendSection').querySelector('.section-note').textContent = state.localPreview
    ? '选择发型，在本机预览轮廓。'
    : '选择发型后，将上传原图生成 AI 效果图。';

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
    styling.textContent = rec.styling ? `打理建议 · ${rec.styling}` : '';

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

  updateStep();
}

function makeBadge(text, className = '') {
  const badge = document.createElement('span');
  badge.className = `badge ${className}`.trim();
  badge.textContent = text;
  return badge;
}

function selectRecommendation(rec, index) {
  if (generationBusy()) {
    scrollToElement($('generateSection'));
    return;
  }
  document.querySelectorAll('.rec-card').forEach((card, cardIndex) => {
    card.classList.toggle('is-selected', cardIndex === index);
  });
  startGenerate(rec);
}

/* =========================================================
   Enhancement adapter
   ========================================================= */

function renderEnhanced() {
  const enhancement = state.enhancement;
  if (!enhancement) return;

  copyCanvas(enhancement.before, $('originalCanvas'));
  copyCanvas(enhancement.canvas, $('enhancedCanvas'));
  setViewTabEnabled('compare', true);

  $('enhanceState').textContent = `图像增强 · ${enhancement.steps.length} 步`;
  $('enhanceSource').textContent = '本机处理';

  const steps = $('enhanceSteps');
  steps.replaceChildren();
  for (const step of enhancement.steps) {
    const li = document.createElement('li');
    li.textContent = [step.label, step.value].filter(Boolean).join(' · ');
    steps.append(li);
  }
}

/** 点击分割时立即显示近似结果，联网模型就绪后再替换。 */
function showMasks() {
  const { sourceCanvas, landmarks, session } = state;
  const { width, height } = sourceCanvas;
  if (!state.masks) {
    const { hair, face } = approximateMasks(landmarks, width, height);
    state.masks = { hair: maskCanvas(hair, width, height, '#e0a24b'), face: maskCanvas(face, width, height, '#67b9ae'), source: 'approx' };
  }
  renderMask();
  if (state.segmentationStarted) return;
  state.segmentationStarted = true;
  import('./segment.js').then(({ segmentHair }) => segmentHair(sourceCanvas)).then(({ hairMask, faceMask }) => {
    if (session !== state.session) return;
    state.masks = {
      hair: maskCanvas(hairMask, width, height, '#e0a24b'),
      face: maskCanvas(faceMask, width, height, '#67b9ae'),
      source: 'module',
    };
    if (state.view === 'mask') renderMask();
  }).catch(() => {
    if (session === state.session) state.segmentationStarted = false;
  });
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
  if ((view === 'mask' || view === 'landmarks') && !state.landmarks) return;
  if (view === 'mask') showMasks();
  if (state.sourceCanvas && (view === 'original' || state.view === 'original')) {
    copyCanvas(view === 'original' ? state.originalCanvas : state.sourceCanvas, $('previewCanvas'));
  }

  if (['original', 'compare', 'landmarks', 'mask'].includes(view)) {
    state.view = view;
  }

  document.querySelectorAll('.view-tab').forEach((tab) => {
    const active = tab.dataset.view === view;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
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
  fitStageFrame();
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

function updateDetectInfo(text) {
  $('detectInfo').textContent = text;
}

/* =========================================================
   Generation
   ========================================================= */

function generationBusy() {
  return ['submit', 'queued', 'running'].includes(state.gen.phase);
}

function lockGeneration(locked) {
  for (const card of $('recList').children) card.setAttribute('aria-disabled', String(locked));
  $('retryBtn').disabled = locked;
  $('regenBtn').disabled = locked;
}

async function startGenerate(rec) {
  if (generationBusy() || !state.analysis || !state.originalCanvas) return;
  const token = ++state.gen.token;
  resetGenerationUI();
  state.selected = rec;
  setHidden('generateSection', false);
  updateStep();
  $('generateTitle').textContent = rec.name;
  $('genStage').classList.add('has-photo');
  state.imageDataUrl ||= state.sourceCanvas.toDataURL('image/jpeg', .9);
  if (state.localPreview) {
    $('genBackdrop').src = state.imageDataUrl;
    renderFallbackResult(buildLocalFallback(rec));
    scrollToElement($('generateSection'));
    return;
  }
  lockGeneration(true);
  state.gen.phase = 'submit';
  const genImage = state.genImageDataUrl ||= state.originalCanvas.toDataURL('image/jpeg', .9);
  const payload = {
    analysisId: state.analysisId,
    image: genImage,
    hairstyleName: rec.name,
    hairstylePrompt: rec.prompt || rec.name,
    shapeName: state.analysis.shape.name,
  };
  $('genBackdrop').src = genImage;
  setHidden('genProcessing', false);
  setHidden('genError', true);
  $('genStatus').textContent = '提交任务';
  $('genStage').dataset.phase = 'submit';
  setGenPhase('submit');
  setGenProgress(3);
  $('genElapsed').textContent = '00:00';
  $('genEstimate').textContent = '预计 40–120 秒';
  scrollToElement($('generateSection'));

  try {
    const data = await apiPost('/api/generate', payload);
    if (token !== state.gen.token) return;
    beginTask(data);
  } catch (error) {
    if (token !== state.gen.token) return;
    failGeneration(error.message || '任务没有提交成功。');
  }
}

function beginTask(data) {
  state.gen.taskId = data.taskId;
  state.gen.startedAt = Date.now();
  state.gen.networkErrors = 0;
  applyTaskProgress(data);
  state.gen.tickTimer = window.setInterval(() => {
    const elapsed = (Date.now() - state.gen.startedAt) / 1000;
    $('genElapsed').textContent = formatElapsed(elapsed);
    if (elapsed > 95) $('genEstimate').textContent = '仍在处理，可稍后查看历史记录';
  }, 1000);
  schedulePoll(data.pollAfterMs || 900);
}

function stopGenTicker() {
  if (state.gen.tickTimer) {
    window.clearInterval(state.gen.tickTimer);
    state.gen.tickTimer = null;
  }
}

function applyTaskProgress(data) {
  const queued = data.status === 'queued';
  state.gen.phase = queued ? 'queued' : 'running';
  $('genStage').dataset.phase = state.gen.phase;
  $('genStatus').textContent = queued
    ? (data.queuePosition ? `排队中 · 第 ${data.queuePosition} 位` : '排队中')
    : ({ prepare: '准备图像', request: '绘制发型', retry: '切换备用模型', download: '下载结果' }[data.phase] || '绘制发型');
  setGenPhase(queued ? 'queue' : data.phase === 'download' ? 'save' : 'render');
  if (Number.isFinite(data.progress)) setGenProgress(data.progress);
}

function schedulePoll(delay = 2000) {
  if (state.gen.pollTimer) window.clearTimeout(state.gen.pollTimer);
  state.gen.pollTimer = window.setTimeout(pollTask, Math.max(500, Math.min(delay, 10000)));
}

async function pollTask() {
  const { token, taskId } = state.gen;
  if (!taskId) return;
  try {
    const data = await apiGet(`/api/generate/${encodeURIComponent(taskId)}`);
    if (token !== state.gen.token) return;
    if (data.status === 'done') {
      const imageUrl = await loadResultUrl(data.imageUrl);
      if (token !== state.gen.token) return releaseResultUrl(imageUrl);
      finishGeneration({ ...data, originalUrl: data.imageUrl, imageUrl });
    } else if (data.status === 'failed') {
      failGeneration(data.error || '图像模型没有返回结果。');
    } else {
      state.gen.networkErrors = 0;
      applyTaskProgress(data);
      schedulePoll(data.pollAfterMs);
    }
  } catch (error) {
    if (token !== state.gen.token) return;
    if (++state.gen.networkErrors <= 3) {
      $('genStatus').textContent = '网络波动，正在重试';
      schedulePoll(2600);
      return;
    }
    failGeneration('暂时无法读取结果，请先查看历史记录，避免重复生成。');
  }
}

function buildLocalFallback(rec) {
  if (!state.sourceCanvas || !state.landmarks) return null;
  const { width, height } = state.sourceCanvas;
  const masks = state.masks || approximateMasks(state.landmarks, width, height);
  return {
    dataUrl: composePreview(state.sourceCanvas, state.landmarks, rec, masks),
    note: '本机合成，仅供参考轮廓。原有头发可能仍会露出。',
  };
}

function renderFallbackResult(fallback, message) {
  showResult('fallback', state.imageDataUrl, fallback.dataUrl, fallback.note, 'jpg');
  setHidden('genError', !message);
  $('genErrorTitle').textContent = 'AI 生成失败，已显示本机预览';
  $('genErrorText').textContent = message || '';
}

function finishGeneration(data) {
  const ext = data.originalUrl.match(/\.(png|webp|jpg)$/i)?.[1] || 'jpg';
  showResult('done', state.genImageDataUrl, data.imageUrl, data.note || 'AI 生成，仅供参考。', ext);
}

function showResult(phase, before, after, note, ext) {
  stopGenerationTimers();
  lockGeneration(false);
  state.gen.phase = phase;
  setGenProgress(100);
  $('genStage').dataset.phase = phase;
  $('genStatus').textContent = phase === 'done' ? '已完成' : '本地合成预览';
  setHidden('genProcessing', true);
  setHidden('genError', true);
  setHidden('resultCompare', false);
  setHidden('genResultActions', false);
  setHidden('regenBtn', phase !== 'done');
  $('genOriginalImage').src = before;
  $('genImage').onload = fitResultFrame;
  $('genImage').src = after;
  $('downloadLink').href = after;
  $('downloadLink').download = `facefit-${phase === 'done' ? 'AI' : 'preview'}-${state.selected.name}.${ext}`;
  $('genNote').textContent = note;
  setSplit('resultFrame', 50);
  fitResultFrame();
  updateStep();
}

function failGeneration(message) {
  lockGeneration(false);
  const fallback = state.selected ? buildLocalFallback(state.selected) : null;
  if (fallback) {
    renderFallbackResult(fallback, message);
    return;
  }

  stopGenerationTimers();
  state.gen.phase = 'failed';
  $('genStage').dataset.phase = 'failed';
  setHidden('genProcessing', true);
  setHidden('resultCompare', true);
  setHidden('genResultActions', true);
  setHidden('genError', false);
  $('genErrorTitle').textContent = '渲染中断';
  $('genErrorText').textContent = message;
}

function retryGeneration() {
  if (state.selected) startGenerate(state.selected);
}

function resetGenerationUI() {
  stopGenerationTimers();
  state.gen.taskId = null;
  state.gen.phase = 'idle';
  releaseResultUrl($('genImage').getAttribute('src'));
  $('genImage').removeAttribute('src');
  $('genOriginalImage').removeAttribute('src');
  $('downloadLink').removeAttribute('href');
  lockGeneration(false);
  state.gen.startedAt = 0;
  $('genStage').dataset.phase = 'idle';
  setHidden('genProcessing', true);
  setHidden('genError', true);
  setHidden('resultCompare', true);
  setHidden('genResultActions', true);
  $('genStatus').textContent = '准备中';
  setGenProgress(0);
  $('genElapsed').textContent = '00:00';
  $('genNote').textContent = '';
  $('genErrorTitle').textContent = '渲染中断';
  $('resultFrame').style.setProperty('--split', '50');
  document.querySelectorAll('.gen-phases li').forEach((item) => {
    item.classList.remove('is-active', 'is-done');
  });
}

function stopGeneration() {
  state.gen.token += 1;
  resetGenerationUI();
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
  $('genBarFill').style.transform = `scaleX(${value / 100})`;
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
  const token = ++state.camera.token;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: state.camera.facing },
      width: { ideal: 1280 },
      height: { ideal: 1280 },
    },
  });
  if (!$('cameraDialog').open || token !== state.camera.token) {
    stream.getTracks().forEach((track) => track.stop());
    return;
  }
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
  if (!state.camera.stream || state.camera.countdownTimer || state.camera.capturedBlob) return;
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

  const token = state.camera.token;
  canvas.toBlob((blob) => {
    if (token !== state.camera.token) return;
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
  state.camera.token++;
  state.camera.capturedBlob = null;
  $('cameraCanvas').width = 1;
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
  element.focus({ preventScroll: true });
  element.scrollIntoView({ behavior: prefersReducedMotion() ? 'instant' : 'smooth', block: 'start' });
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
