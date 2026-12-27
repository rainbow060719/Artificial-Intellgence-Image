// 受保护的 JSON 与效果图共用访问口令。图片通过 Blob URL 展示，口令不会出现在链接里。
const key = 'facefit-access-code';
const $ = (id) => document.getElementById(id);
let pendingCode;

function askAccessCode() {
  if (pendingCode) return pendingCode;
  const dialog = $('accessDialog');
  const input = $('accessInput');
  const form = $('accessForm');
  const error = $('accessError');
  pendingCode = new Promise((resolve) => {
    input.value = '';
    error.classList.add('hidden');
    form.onsubmit = (event) => {
      event.preventDefault();
      if (!input.value.trim()) {
        error.textContent = '请输入访问口令。';
        error.classList.remove('hidden');
        input.focus();
        return;
      }
      dialog.close('ok');
    };
    $('accessCancel').onclick = () => dialog.close('');
    dialog.returnValue = '';
    dialog.onclose = () => {
      const code = dialog.returnValue === 'ok' ? input.value.trim() : '';
      input.value = '';
      pendingCode = null;
      resolve(code);
    };
    dialog.showModal();
    input.focus();
  });
  return pendingCode;
}

async function request(path, { body, signal, image = false } = {}) {
  const method = body === undefined ? 'GET' : 'POST';
  const encoded = JSON.stringify(body);
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    const code = sessionStorage.getItem(key);
    const timeout = AbortSignal.timeout(path === '/api/analyze' ? 180000 : 30000);
    const response = await fetch(path, {
      method,
      headers: {
        ...(encoded ? { 'Content-Type': 'application/json' } : {}),
        ...(code ? { 'X-Access-Code': code } : {}),
      },
      body: encoded,
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (image && response.ok) {
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) throw new Error('无法显示效果图。');
      return URL.createObjectURL(blob);
    }
    const data = await response.json().catch(() => null);
    if (response.status === 401 && data?.needCode) {
      sessionStorage.removeItem(key);
      if (attempt) throw new Error('访问口令不正确，请重试。');
      const entered = await askAccessCode();
      if (!entered) throw new Error('已取消，输入访问口令后可重试。');
      sessionStorage.setItem(key, entered);
      continue;
    }
    if (!response.ok || !data) throw new Error(data?.error || `请求失败（${response.status}）`);
    return data;
  }
}

export const apiGet = (path, signal) => request(path, { signal });
export const apiPost = (path, body, signal) => request(path, { body, signal });

export async function loadResultUrl(path) {
  if (path?.startsWith('data:image/')) return path;
  if (!/^\/uploads\/[\w-]+\.(png|webp|jpg)$/i.test(path)) throw new Error('效果图地址无效。');
  return request(path, { image: true });
}

export function releaseResultUrl(url) {
  if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
}
