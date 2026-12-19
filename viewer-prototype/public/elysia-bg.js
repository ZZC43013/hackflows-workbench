// Elysia custom wallpaper switcher for Hackflows workbench.
// Supports bundled defaults, optional repo-local wallpapers/ (or ELYSIA_WALLPAPER_DIR),
// and user-uploaded images (persisted via IndexedDB + localStorage).

const STORAGE_KEY = 'hf.elysia.bg.v1';
const DEFAULT_URL = '/elysia/bg-default.jpg';
const DEFAULT_STATE = {
  url: DEFAULT_URL,
  name: '052 - 月夜樱花白鸽捧花壁纸（默认）',
  dim: 32,       // 0..85 %
  blur: 0,       // 0..16 px
  pos: 'center', // center | top | bottom
  custom: false,
};

function readState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    return { ...DEFAULT_STATE, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function saveState(s) {
  try {
    const copy = { ...s };
    if (copy.custom) copy.url = ''; // stored in IndexedDB instead
    localStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
  } catch {}
}

// Tiny IndexedDB wrapper for custom uploaded images
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('hf-elysia-bg', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('images');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbSetCustom(dataUrl) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('images', 'readwrite');
    tx.objectStore('images').put(dataUrl, 'custom');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function idbGetCustom() {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('images', 'readonly');
    const req = tx.objectStore('images').get('custom');
    req.onsuccess = () => resolve(req.result || '');
    req.onerror = () => reject(req.error);
  });
}
async function idbClearCustom() {
  try {
    const db = await idbOpen();
    await new Promise((resolve) => {
      const tx = db.transaction('images', 'readwrite');
      tx.objectStore('images').delete('custom');
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  } catch {}
}

let state = readState();
let gallery = [];
let filtered = [];

// Background layers behind everything
const bgLayer = document.createElement('div');
bgLayer.id = 'elysiaBgLayer';
bgLayer.setAttribute('aria-hidden', 'true');
const bgScrim = document.createElement('div');
bgScrim.id = 'elysiaBgScrim';
bgScrim.setAttribute('aria-hidden', 'true');
document.body.prepend(bgScrim);
document.body.prepend(bgLayer);

function applyBg() {
  const url = state.url || DEFAULT_URL;
  bgLayer.style.backgroundImage = `url("${url.replace(/"/g, '\\"')}")`;
  bgLayer.style.backgroundPosition =
    state.pos === 'top' ? 'center top' : state.pos === 'bottom' ? 'center bottom' : 'center center';
  bgLayer.style.filter = state.blur > 0 ? `blur(${state.blur}px)` : 'none';
  bgLayer.style.transform = state.blur > 0 ? 'scale(1.04)' : 'none';
  const a = Math.max(0, Math.min(85, Number(state.dim) || 0)) / 100;
  bgScrim.style.background = `linear-gradient(180deg, rgba(16,9,26,${(a * 0.85).toFixed(3)}), rgba(16,9,26,${a.toFixed(3)}))`;
  document.documentElement.style.setProperty('--ely-bg-dim', String(a));
}

// Inject header button
const hdrRight = document.querySelector('header .hdr-right') || document.querySelector('header');
const triggerBtn = document.createElement('button');
triggerBtn.type = 'button';
triggerBtn.id = 'elysiaBgBtn';
triggerBtn.className = 'ely-bg-btn';
triggerBtn.innerHTML = '<span>换背景</span>';
triggerBtn.title = '更换自定义背景图片（支持内置壁纸、本地上传，或通过 ELYSIA_WALLPAPER_DIR 指定图库）';
if (hdrRight) hdrRight.prepend(triggerBtn);

// Build picker modal
const panel = document.createElement('section');
panel.id = 'elysiaBgPanel';
panel.className = 'ely-bg-panel';
panel.hidden = true;
panel.setAttribute('aria-label', '自定义背景图片');
panel.innerHTML = `
  <div class="ely-bg-head">
    <div>
      <strong>自定义背景 · 爱莉希雅图库</strong>
      <small id="elyBgCurrent"></small>
    </div>
    <button type="button" id="elyBgClose" class="ely-bg-icon-btn" title="关闭">×</button>
  </div>
  <div class="ely-bg-actions">
    <button type="button" id="elyBgPrev">上一张</button>
    <button type="button" id="elyBgRandom" class="ely-primary">随机换一张</button>
    <button type="button" id="elyBgNext">下一张</button>
    <label class="ely-bg-upload">
      上传图片
      <input type="file" id="elyBgFile" accept="image/*" hidden />
    </label>
    <button type="button" id="elyBgReset">默认</button>
  </div>
  <div class="ely-bg-sliders">
    <label>暗度遮罩 <input id="elyBgDim" type="range" min="0" max="85" step="1" /><span id="elyBgDimVal"></span></label>
    <label>背景模糊 <input id="elyBgBlur" type="range" min="0" max="16" step="1" /><span id="elyBgBlurVal"></span></label>
    <label>对齐位置
      <select id="elyBgPos">
        <option value="center">居中</option>
        <option value="top">靠上（人物头部）</option>
        <option value="bottom">靠下</option>
      </select>
    </label>
  </div>
  <input id="elyBgSearch" type="text" placeholder="搜索文件名（如：月夜、星海、花、生日、昔涟）…" />
  <div id="elyBgGrid" class="ely-bg-grid"></div>
`;
document.body.append(panel);

const $el = (id) => document.getElementById(id);
const currentEl = $el('elyBgCurrent');
const dimInput = $el('elyBgDim');
const dimVal = $el('elyBgDimVal');
const blurInput = $el('elyBgBlur');
const blurVal = $el('elyBgBlurVal');
const posSelect = $el('elyBgPos');
const searchInput = $el('elyBgSearch');
const gridEl = $el('elyBgGrid');

function syncControls() {
  dimInput.value = String(state.dim);
  dimVal.textContent = `${state.dim}%`;
  blurInput.value = String(state.blur);
  blurVal.textContent = `${state.blur}px`;
  posSelect.value = state.pos || 'center';
  currentEl.textContent = state.name ? `当前：${state.name}` : '当前：自定义图片';
  gridEl.querySelectorAll('.ely-bg-thumb').forEach((btn) => {
    btn.classList.toggle('active', !state.custom && btn.dataset.url === state.url);
  });
}

function setWallpaper(item) {
  state.url = item.url;
  state.name = item.name;
  state.custom = false;
  saveState(state);
  idbClearCustom();
  applyBg();
  syncControls();
}

function renderGrid() {
  const q = (searchInput.value || '').trim().toLowerCase();
  filtered = q ? gallery.filter((it) => it.name.toLowerCase().includes(q)) : gallery;
  gridEl.innerHTML = '';
  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'ely-bg-empty';
    empty.textContent = '没有匹配的图片';
    gridEl.append(empty);
    return;
  }
  const frag = document.createDocumentFragment();
  for (const item of filtered) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ely-bg-thumb';
    btn.dataset.url = item.url;
    btn.title = item.name;
    if (!state.custom && item.url === state.url) btn.classList.add('active');
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = item.url;
    img.alt = item.name;
    const cap = document.createElement('span');
    cap.textContent = item.name;
    btn.append(img, cap);
    btn.onclick = () => setWallpaper(item);
    frag.append(btn);
  }
  gridEl.append(frag);
}

let loadedGallery = false;
async function ensureGallery() {
  if (loadedGallery) return;
  loadedGallery = true;
  try {
    const res = await fetch('/api/elysia/wallpapers', { cache: 'no-store' });
    const data = await res.json();
    gallery = Array.isArray(data.items) ? data.items : [];
  } catch {
    gallery = [
      { id: 'builtin:bg-default', name: '052 - 月夜樱花白鸽捧花壁纸（默认）', url: DEFAULT_URL },
      { id: 'builtin:idle', name: '034 - 星海中的白裙少女', url: '/elysia/idle.jpg' },
    ];
  }
  renderGrid();
}

function stepGallery(delta) {
  const list = filtered.length ? filtered : gallery;
  if (!list.length) return;
  const idx = list.findIndex((it) => it.url === state.url);
  const next = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
  setWallpaper(list[next]);
}

triggerBtn.onclick = async () => {
  panel.hidden = !panel.hidden;
  if (!panel.hidden) {
    await ensureGallery();
    syncControls();
  }
};
$el('elyBgClose').onclick = () => { panel.hidden = true; };
$el('elyBgPrev').onclick = async () => { await ensureGallery(); stepGallery(-1); };
$el('elyBgNext').onclick = async () => { await ensureGallery(); stepGallery(1); };
$el('elyBgRandom').onclick = async () => {
  await ensureGallery();
  const list = gallery.filter((it) => it.url !== state.url);
  if (!list.length) return;
  setWallpaper(list[Math.floor(Math.random() * list.length)]);
};
$el('elyBgReset').onclick = () => {
  setWallpaper({ url: DEFAULT_URL, name: DEFAULT_STATE.name });
  state.dim = DEFAULT_STATE.dim;
  state.blur = DEFAULT_STATE.blur;
  state.pos = DEFAULT_STATE.pos;
  saveState(state);
  applyBg();
  syncControls();
};
$el('elyBgFile').onchange = async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    const dataUrl = String(reader.result || '');
    if (!dataUrl.startsWith('data:image/')) return;
    state.url = dataUrl;
    state.name = file.name.replace(/\.[^.]+$/, '');
    state.custom = true;
    saveState(state);
    try { await idbSetCustom(dataUrl); } catch {}
    applyBg();
    syncControls();
  };
  reader.readAsDataURL(file);
  e.target.value = '';
};

dimInput.oninput = () => {
  state.dim = Number(dimInput.value);
  dimVal.textContent = `${state.dim}%`;
  saveState(state);
  applyBg();
};
blurInput.oninput = () => {
  state.blur = Number(blurInput.value);
  blurVal.textContent = `${state.blur}px`;
  saveState(state);
  applyBg();
};
posSelect.onchange = () => {
  state.pos = posSelect.value;
  saveState(state);
  applyBg();
};
searchInput.oninput = renderGrid;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !panel.hidden) panel.hidden = true;
});

// Boot: restore custom IndexedDB image if set
(async () => {
  if (state.custom) {
    try {
      const saved = await idbGetCustom();
      if (saved) state.url = saved;
      else { state.custom = false; state.url = DEFAULT_URL; }
    } catch {
      state.custom = false; state.url = DEFAULT_URL;
    }
  }
  applyBg();
  syncControls();
})();
