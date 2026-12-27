import { apiGet, loadResultUrl, releaseResultUrl } from './api.js';
import { $, setHidden } from './dom.js';

const historyState = {
  kind: 'all',
  token: 0,
  loading: false,
  items: [],
  hasMore: false,
  imageUrl: null,
  offset: 0,
};

export function initHistory() {
  $('historyOpenBtn').addEventListener('click', openHistory);
  $('historyCloseBtn').addEventListener('click', closeHistory);
  $('historyRefreshBtn').addEventListener('click', () => loadHistory(historyState.kind));
  $('historyBackBtn').addEventListener('click', () => {
    historyState.token++;
    showHistoryList();
    historyState.lastRow?.focus();
  });
  $('historyMoreBtn').addEventListener('click', () => loadHistory(historyState.kind, true));
  document.querySelectorAll('[data-history-kind]').forEach((tab) => {
    tab.addEventListener('click', () => {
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
}

function openHistory() {
  setHistoryKind('all');
  if (!$('historyDialog').open) $('historyDialog').showModal();
  loadHistory('all');
}

function closeHistory() {
  historyState.token += 1;
  clearHistoryDetail();
  historyState.loading = false;
  if ($('historyDialog').open) $('historyDialog').close();
}

function setHistoryKind(kind) {
  historyState.kind = kind;
  document.querySelectorAll('[data-history-kind]').forEach((tab) => {
    const active = tab.dataset.historyKind === kind;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
}

function clearHistoryDetail() {
  releaseResultUrl(historyState.imageUrl);
  historyState.imageUrl = null;
  $('historyDetailBody').replaceChildren();
}

function showHistoryList() {
  clearHistoryDetail();
  setHidden('historyList', false);
  setHidden('historyDetail', true);
  setHidden('historyMoreBtn', !historyState.hasMore);
  setHidden('historyEmpty', historyState.items.length > 0 || historyState.loading);
}

async function loadHistory(kind = historyState.kind, append = false) {
  const history = historyState;
  const token = ++history.token;
  history.loading = true;
  if (!append) {
    history.items = [];
    history.offset = 0;
    history.hasMore = false;
    $('historyList').replaceChildren();
  }
  showHistoryList();
  $('historyMoreBtn').disabled = true;
  $('historyStatus').textContent = '正在读取历史记录…';
  const limit = 20;
  try {
    const data = await apiGet(`/api/history?kind=${kind}&limit=${limit}&offset=${history.offset}`);
    if (token !== history.token) return;

    const pages = [data.pagination?.analyses, data.pagination?.generations];
    history.hasMore = pages.some((page) => page?.hasMore);
    history.offset += limit;
    const rows = [
      ...history.items,
      ...(data.analyses || []).map((item) => ({ ...item, _kind: 'analysis' })),
      ...(data.generations || []).map((item) => ({ ...item, _kind: 'generation' })),
    ];
    history.items = [...new Map(rows.map((row) => [row._kind + row.id, row])).values()]
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    renderHistoryItems(history.items);
    const total = pages.reduce((sum, page) => sum + (page?.total || 0), 0) || history.items.length;
    $('historyStatus').textContent = total ? `已显示 ${history.items.length} 条，共 ${total} 条` : '没有匹配的记录';
    setHidden('historyMoreBtn', !history.hasMore);
  } catch (error) {
    if (token === history.token) $('historyStatus').textContent = error.message || '历史记录读取失败。';
  } finally {
    if (token === history.token) {
      history.loading = false;
      $('historyMoreBtn').disabled = false;
    }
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
      sub.textContent = `匹配度 ${formatPercent(item.confidence)} · ${src}`;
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
    row.addEventListener('click', () => {
      historyState.lastRow = row;
      openHistoryDetail(item._kind, item.id);
    });
    fragment.append(row);
  }

  list.replaceChildren(fragment);
  setHidden(list, items.length === 0);
  setHidden('historyEmpty', items.length > 0);
}

async function openHistoryDetail(kind, id) {
  const token = ++historyState.token;
  historyState.loading = false;
  $('historyMoreBtn').disabled = false;
  setHidden('historyMoreBtn', true);
  setHidden('historyList', true);
  setHidden('historyEmpty', true);
  setHidden('historyDetail', false);
  $('historyBackBtn').focus();
  const body = $('historyDetailBody');
  body.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'history-detail-text';
  loading.textContent = '正在读取详情…';
  body.append(loading);

  try {
    const data = await apiGet(`/api/history/${encodeURIComponent(id)}?kind=${encodeURIComponent(kind === 'analysis' ? 'analyses' : 'generations')}`);
    if (token !== historyState.token) return;
    const item = data.item || data.also?.item;
    if (item?.imageUrl) {
      const url = await loadResultUrl(item.imageUrl);
      if (token !== historyState.token) return releaseResultUrl(url);
      historyState.imageUrl = url;
    }
    renderHistoryDetail(item, kind);
  } catch (error) {
    if (token !== historyState.token) return;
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
      ['匹配度', formatPercent(item.confidence)],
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
        if (rec.reason) li.append(document.createTextNode(` · ${rec.reason}`));
        list.append(li);
      }
      body.append(heading, list);
    }

    const labels = {
      lengthWidthRatio: '脸长宽比', jawCheekRatio: '下颌宽 / 颧宽', foreheadCheekRatio: '额宽 / 颧宽',
      lowerFaceRatio: '中下脸高 / 颧宽', chinCheekRatio: '下巴宽 / 颧宽', jawAngle: '下颌角',
      symmetry: '左右对称度', chinAngle: '下巴角度',
    };
    const metrics = Object.entries(labels).filter(([key]) => typeof item.metrics?.[key] === 'number');
    if (metrics.length) {
      const heading = document.createElement('p');
      heading.className = 'history-detail-meta';
      heading.style.marginTop = '20px';
      heading.textContent = '关键指标';
      body.append(heading, buildHistoryKv(metrics.map(([key, label]) => [label, formatMetricValue(item.metrics[key])])));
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
      image.src = historyState.imageUrl;
      image.alt = `${item.hairstyleName || '发型'}效果图`;
      const download = document.createElement('a');
      download.href = historyState.imageUrl;
      download.className = 'link-btn';
      download.download = item.imageUrl.split('/').pop();
      download.textContent = '下载效果图';
      body.append(image, download);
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
