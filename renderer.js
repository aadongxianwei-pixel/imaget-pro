const webview = document.getElementById('webview');
const urlInput = document.getElementById('urlInput');
const grid = document.getElementById('grid');
const saveDirInput = document.getElementById('saveDirInput');
const statusText = document.getElementById('statusText');
const batchStatus = document.getElementById('batchStatus');
const btnAutoScroll = document.getElementById('btnAutoScroll');
const btnSaveAll = document.getElementById('btnSaveAll');
const progressWrap = document.getElementById('progressWrap');
const progressBar = document.getElementById('progressBar');
const renameTpl = document.getElementById('renameTpl');
const renamePreview = document.getElementById('renamePreview');
const scrollIntervalInput = document.getElementById('scrollIntervalMs');
const scrollStepInput = document.getElementById('scrollStepPx');
const pageInfo = document.getElementById('pageInfo');
const btnPrevPage = document.getElementById('btnPrevPage');
const btnNextPage = document.getElementById('btnNextPage');
const sourceFilterEl = document.getElementById('sourceFilter');

const SELECTOR_STORE_KEY = 'ipCustomNextSelectorsV2';
const MAX_ALL_RENDER = 400;

const imagesMap = new Map();
const renderedKeys = new Set();
const urlTitleCache = new Map();
const pageOrder = [];

let seqCounter = 0;
let saveDir = '';
let scrollTimer = null;
let autoScrolling = false;
let batchRunning = false;
let batchAbort = false;
let dlRunning = false;
let dlAbort = false;
let statsTimer = null;
let lastPageClickTime = 0;
let lastTurnFromUrl = '';
let selectedSource = 'all';

let prevScrollY = -1;
let bottomStableCount = 0;

let customNextRules = {};
try {
  customNextRules = JSON.parse(localStorage.getItem(SELECTOR_STORE_KEY) || '{}') || {};
} catch {
  customNextRules = {};
}
function saveCustomRules() {
  try { localStorage.setItem(SELECTOR_STORE_KEY, JSON.stringify(customNextRules)); } catch {}
}
function getCurrentHost() {
  try { return new URL(webview.getURL()).hostname; } catch { return ''; }
}
function describeRule(rule) {
  if (!rule) return '';
  if (rule.mode === 'urlParam' && rule.param) return `页码参数 ${rule.param}+1`;
  return rule.selector || String(rule);
}
function updatePickStatus() {
  const host = getCurrentHost();
  if (host && customNextRules[host]) {
    batchStatus.textContent = `已记住 ${host} 翻页（${describeRule(customNextRules[host])}）`;
  }
}

let filterState = {
  exts: new Set(['jpg', 'png', 'webp', 'gif', 'svg', 'avif']),
  minW: 0, maxW: 99999,
  minH: 0, maxH: 99999,
  include: [], exclude: [],
  sortBy: 'order'
};

(async () => {
  document.title = 'ImagetPro v2.8';
  const brandEl = document.querySelector('.brand');
  if (brandEl) brandEl.textContent = 'ImagetPro v2.8';

  saveDir = await window.api.getDefaultDir();
  saveDirInput.value = saveDir;
  updateRenamePreview();
  updateCounters();
  statusText.textContent = 'ImagetPro v2.8 已就绪（实时同步无刷新翻页网址栏）';
})();

function getScrollIntervalMs() {
  const v = Number(scrollIntervalInput.value);
  return Number.isFinite(v) && v >= 100 ? Math.min(v, 60000) : 1800;
}

function getScrollStepPx() {
  const v = Number(scrollStepInput.value);
  return Number.isFinite(v) && v >= 100 ? Math.min(v, 5000) : 750;
}

function getDlConcurrency() {
  const el = document.getElementById('dlConcurrency');
  const v = el ? Number(el.value) : 16;
  return Number.isFinite(v) && v >= 1 ? Math.min(Math.round(v), 50) : 16;
}

function getDlDelayMs() {
  const el = document.getElementById('dlDelayMs');
  const v = el ? Number(el.value) : 0;
  return Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 10000) : 0;
}

function cleanPageUrl(u) {
  try {
    const parsed = new URL(u);
    parsed.hash = '';
    return parsed.href;
  } catch {
    return String(u || '');
  }
}

function getDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'site'; }
}

function extractPageNum(url) {
  try {
    const u = new URL(url);
    for (const k of ['p', 'page', 'pg', 'ful_iPageNumber', 'pageNumber']) {
      const val = u.searchParams.get(k);
      if (val && /^\d+$/.test(val)) return `P${val}`;
    }
    const m = u.pathname.match(/\/page\/(\d+)/i);
    if (m) return `P${m[1]}`;
  } catch {}
  return '';
}

function safePageTitle() {
  try { return (webview.getTitle() || getDomain(webview.getURL())).trim().slice(0, 45); } catch { return 'page'; }
}

function makeFolderLabel(img) {
  const pTag = extractPageNum(img.sourceUrl || img.referer || '');
  const d = (img.domain || 'site').trim();
  const t = (img.pageTitle || '').trim();
  const base = (!t || t === d) ? d : `${d} - ${t}`.slice(0, 48);
  return pTag ? `${base} [${pTag}]` : base;
}

function makeShortLabel(pageUrl) {
  const d = getDomain(pageUrl);
  const pTag = extractPageNum(pageUrl);
  const title = urlTitleCache.get(pageUrl) || '';
  const tail = pTag ? ` ${pTag}` : '';
  return title ? `${d}${tail} · ${title.slice(0, 18)}` : `${d}${tail}`;
}

function tryUpgradeUrl(rawUrl) {
  if (!document.getElementById('chkUpgradeOrig').checked) return rawUrl;
  try {
    let upgraded = rawUrl.replace(
      /_(\d+x\d*|\d*x\d+|pico|icon|thumb|small|compact|medium|large|grande)(?=\.(jpg|jpeg|png|webp|gif)(\?|$))/i,
      ''
    );
    const u = new URL(upgraded);
    if (u.searchParams.has('width') && Number(u.searchParams.get('width')) < 1500) {
      u.searchParams.delete('width');
      upgraded = u.href;
    }
    return upgraded;
  } catch {
    return rawUrl;
  }
}

function getExt(url, mime = '') {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  if (mime.includes('svg')) return 'svg';
  if (mime.includes('avif')) return 'avif';
  const m = String(url).split('?')[0].match(/\.(jpg|jpeg|png|webp|gif|svg|avif|bmp)/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

function getBaseFilename(url) {
  try {
    const seg = new URL(url).pathname.split('/').pop() || 'image';
    return decodeURIComponent(seg).replace(/\.[^.]+$/, '') || 'image';
  } catch {
    return 'image';
  }
}

function formatName(img, index1) {
  const tpl = (renameTpl.value || '{name}').trim();
  const base = getBaseFilename(img.fallbackUrl || img.url);
  return tpl
    .replace(/\{name\}/g, base)
    .replace(/\{index:(\d+)\}/g, (_, pad) => String(index1).padStart(Number(pad), '0'))
    .replace(/\{index\}/g, String(index1))
    .replace(/\{width\}/g, String(img.width || 0))
    .replace(/\{height\}/g, String(img.height || 0))
    .replace(/\{domain\}/g, img.domain || 'site')
    .replace(/\{title\}/g, img.pageTitle || 'page');
}

function updateRenamePreview() {
  const sample = { url: 'https://polar.it/clip_403.jpg', width: 1800, height: 1800, domain: 'polar.it', pageTitle: 'ClipOn' };
  renamePreview.textContent = '示例: ' + formatName(sample, 1);
}
renameTpl.addEventListener('input', updateRenamePreview);

function matchesFilter(img) {
  if (selectedSource !== 'all' && img.sourceKey !== selectedSource) return false;
  if (!filterState.exts.has(img.ext)) return false;
  if (img.width > 0 && (img.width < filterState.minW || img.width > filterState.maxW)) return false;
  if (img.height > 0 && (img.height < filterState.minH || img.height > filterState.maxH)) return false;
  const hay = (img.filename + ' ' + img.url).toLowerCase();
  if (filterState.include.length && !filterState.include.some(k => hay.includes(k))) return false;
  if (filterState.exclude.length && filterState.exclude.some(k => hay.includes(k))) return false;
  return true;
}

function getVisibleSorted() {
  const list = Array.from(imagesMap.values()).filter(matchesFilter);
  switch (filterState.sortBy) {
    case 'areaDesc': list.sort((a, b) => (b.width * b.height) - (a.width * a.height)); break;
    case 'widthDesc': list.sort((a, b) => b.width - a.width); break;
    case 'nameAsc': list.sort((a, b) => a.filename.localeCompare(b.filename)); break;
    default: list.sort((a, b) => a.order - b.order);
  }
  return list;
}

function ensurePageInOrder(sourceKey) {
  if (sourceKey && !pageOrder.includes(sourceKey)) {
    pageOrder.push(sourceKey);
  }
}

function getPageCounts() {
  const counts = new Map();
  for (const img of imagesMap.values()) {
    counts.set(img.sourceKey, (counts.get(img.sourceKey) || 0) + 1);
  }
  return counts;
}

function refreshSourceFilter(counts) {
  if (selectedSource !== 'all' && !counts.has(selectedSource)) {
    selectedSource = 'all';
  }
  const prev = selectedSource;
  sourceFilterEl.innerHTML = '';

  const optAll = document.createElement('option');
  optAll.value = 'all';
  optAll.textContent = `全部网页汇总（共 ${pageOrder.length} 页 / ${imagesMap.size} 张）`;
  sourceFilterEl.appendChild(optAll);

  pageOrder.forEach((key, idx) => {
    const cnt = counts.get(key) || 0;
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = `第 ${idx + 1} 页: ${makeShortLabel(key)}（${cnt} 张）`;
    sourceFilterEl.appendChild(opt);
  });
  sourceFilterEl.value = prev;
}

sourceFilterEl.addEventListener('change', () => {
  selectedSource = sourceFilterEl.value;
  renderCurrentPage();
});

function createCardElement(img) {
  const card = document.createElement('div');
  card.className = `card${img.selected ? ' selected' : ''}`;
  card.dataset.key = img.url;
  const dim = img.width && img.height ? `${img.width}x${img.height}` : '...';
  const tip = `来源: ${makeFolderLabel(img)}\n页面: ${img.sourceUrl || img.referer}\n图片: ${img.url}`;

  card.innerHTML = `
    <input type="checkbox" class="card-check" ${img.selected ? 'checked' : ''} />
    <span class="card-badge">${dim}</span>
    <span class="card-ext">${img.ext}</span>
    <img src="${img.fallbackUrl}" loading="lazy" title="${tip.replace(/"/g, '&quot;')}" />
    <div class="card-name" title="${tip.replace(/"/g, '&quot;')}">${img.filename}</div>
    <div class="card-btns">
      <button class="btn-save-one">保存</button>
      <button class="btn-copy-one">复制链</button>
    </div>
  `;

  card.querySelector('.card-check').addEventListener('change', (e) => {
    img.selected = e.target.checked;
    card.classList.toggle('selected', img.selected);
    updateCounters();
  });

  const elImg = card.querySelector('img');
  const badge = card.querySelector('.card-badge');
  elImg.addEventListener('load', () => {
    if (!img.width && elImg.naturalWidth) {
      img.width = elImg.naturalWidth;
      img.height = elImg.naturalHeight;
      badge.textContent = `${img.width}x${img.height}`;
    }
  });
  elImg.addEventListener('click', () => {
    document.getElementById('lightboxImg').src = img.url;
    document.getElementById('lightbox').classList.add('open');
  });

  card.querySelector('.btn-copy-one').addEventListener('click', async () => {
    await window.api.copyText(img.url);
    statusText.textContent = '已复制图片链接';
  });

  card.querySelector('.btn-save-one').addEventListener('click', () => downloadBatch([img]));
  return card;
}

function updateCounters() {
  const counts = getPageCounts();
  refreshSourceFilter(counts);
  const visible = getVisibleSorted();
  const selectedCount = visible.filter(i => i.selected).length;

  document.getElementById('countTotal').textContent = imagesMap.size;
  document.getElementById('countVisible').textContent = visible.length;
  if (!dlRunning) {
    const label = selectedSource === 'all' ? '全部保存' : '保存本页';
    btnSaveAll.textContent = `${label} (${selectedCount})`;
    btnSaveAll.className = 'primary';
  }

  const totalPages = pageOrder.length;
  if (totalPages === 0) {
    pageInfo.textContent = '暂无已抓网页';
    btnPrevPage.disabled = true;
    btnNextPage.disabled = true;
  } else if (selectedSource === 'all') {
    pageInfo.textContent = `全部汇总（共 ${totalPages} 个网页 / ${imagesMap.size} 张）`;
    btnPrevPage.disabled = false;
    btnNextPage.disabled = false;
  } else {
    const idx = pageOrder.indexOf(selectedSource);
    const pTag = extractPageNum(selectedSource);
    pageInfo.textContent = `网页 ${idx + 1}/${totalPages}${pTag ? ' [' + pTag + ']' : ''}（本页 ${visible.length} 张）`;
    btnPrevPage.disabled = idx <= 0;
    btnNextPage.disabled = idx >= totalPages - 1;
  }
}

function scheduleCounters() {
  if (statsTimer) return;
  statsTimer = setTimeout(() => {
    statsTimer = null;
    updateCounters();
  }, 250);
}

function renderCurrentPage() {
  const visible = getVisibleSorted();
  const listToRender = (selectedSource === 'all' && visible.length > MAX_ALL_RENDER)
    ? visible.slice(0, MAX_ALL_RENDER)
    : visible;

  grid.innerHTML = '';
  renderedKeys.clear();
  const frag = document.createDocumentFragment();
  listToRender.forEach((img) => {
    renderedKeys.add(img.url);
    frag.appendChild(createCardElement(img));
  });
  grid.appendChild(frag);
  grid.scrollTop = 0;
  updateCounters();
}

function addImage(raw, fromDom = false) {
  if (!raw || !raw.url || !/^https?:\/\//i.test(raw.url)) return;
  const fallbackUrl = raw.url;
  const key = tryUpgradeUrl(fallbackUrl);

  const refUrl = cleanPageUrl(raw.referer || webview.getURL() || '');
  const domain = getDomain(refUrl);
  let title = (raw.pageTitle || '').trim().slice(0, 45);

  if (fromDom && refUrl) {
    if (title) urlTitleCache.set(refUrl, title);
  } else if (!title) {
    if (urlTitleCache.has(refUrl)) {
      title = urlTitleCache.get(refUrl);
    } else if (refUrl === cleanPageUrl(webview.getURL())) {
      title = safePageTitle();
    } else {
      title = domain;
    }
  }
  const sourceKey = refUrl || domain;

  if (imagesMap.has(key)) {
    const ex = imagesMap.get(key);
    if (raw.width > ex.width) ex.width = raw.width;
    if (raw.height > ex.height) ex.height = raw.height;
    if (raw.mime && !ex.mime) ex.mime = raw.mime;

    if (fromDom && !ex.fromDom) {
      ex.fromDom = true;
      ex.referer = refUrl;
      ex.sourceUrl = refUrl;
      ex.domain = domain;
      ex.pageTitle = title;
      ex.sourceKey = sourceKey;
      ensurePageInOrder(sourceKey);
      scheduleCounters();
    }

    if (renderedKeys.has(key) && ex.width && ex.height) {
      const card = grid.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
      if (card) card.querySelector('.card-badge').textContent = `${ex.width}x${ex.height}`;
    }
    return;
  }

  ensurePageInOrder(sourceKey);

  const item = {
    order: ++seqCounter,
    url: key,
    fallbackUrl,
    mime: raw.mime || '',
    ext: getExt(key, raw.mime || ''),
    width: raw.width || 0,
    height: raw.height || 0,
    filename: getBaseFilename(key),
    referer: refUrl,
    sourceUrl: refUrl,
    domain,
    pageTitle: title,
    sourceKey,
    fromDom,
    selected: true
  };
  imagesMap.set(key, item);

  if (filterState.sortBy === 'order' && matchesFilter(item)) {
    const canAppend = (selectedSource === sourceKey) || (selectedSource === 'all' && renderedKeys.size < MAX_ALL_RENDER);
    if (canAppend) {
      renderedKeys.add(key);
      grid.appendChild(createCardElement(item));
    }
  }
  scheduleCounters();
}

async function scanDomImages(includeBg = false) {
  try {
    const res = await webview.executeJavaScript(`
      (() => {
        const out = [];
        const bestSrcset = (ss) => {
          if (!ss) return '';
          let best = '', maxW = -1;
          ss.split(',').forEach(p => {
            const [u, w] = p.trim().split(/\\s+/);
            const val = w ? parseFloat(w) : 0;
            if (u && val >= maxW) { maxW = val; best = u; }
          });
          return best;
        };
        const toAbs = (u) => { try { return new URL(u, location.href).href; } catch { return ''; } };

        document.querySelectorAll('img').forEach(img => {
          if (img.loading === 'lazy') img.loading = 'eager';
          const raw = bestSrcset(img.getAttribute('srcset'))
            || img.currentSrc
            || img.getAttribute('data-src')
            || img.getAttribute('data-lazy-src')
            || img.getAttribute('data-original')
            || img.src;
          const u = toAbs(raw);
          if (u && u.startsWith('http')) out.push({ url: u, width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
        });

        document.querySelectorAll('picture source[srcset]').forEach(s => {
          const u = toAbs(bestSrcset(s.getAttribute('srcset')));
          if (u && u.startsWith('http')) out.push({ url: u, width: 0, height: 0 });
        });

        if (${includeBg ? 'true' : 'false'}) {
          const nodes = document.querySelectorAll('div, section, header, a, figure');
          for (let i = 0; i < Math.min(nodes.length, 1500); i++) {
            const bg = getComputedStyle(nodes[i]).backgroundImage;
            if (bg && bg !== 'none') {
              const m = bg.match(/url\\(["']?([^"')]+)["']?\\)/);
              if (m && m[1]) {
                const u = toAbs(m[1]);
                if (u && u.startsWith('http')) out.push({ url: u, width: 0, height: 0 });
              }
            }
          }
        }
        return { title: document.title, href: location.href, items: out };
      })();
    `);
    if (res && res.items) {
      const cleaned = cleanPageUrl(res.href);
      // 实时同步顶部网址栏（兼容所有无刷新 AJAX / history.pushState 网站）
      if (cleaned && document.activeElement !== urlInput && urlInput.value !== cleaned) {
        urlInput.value = cleaned;
      }
      if (cleaned && res.title) urlTitleCache.set(cleaned, res.title.trim().slice(0, 45));
      res.items.forEach(item => addImage({ ...item, referer: cleaned, pageTitle: res.title }, true));
    }
  } catch {}
}

webview.addEventListener('console-message', (e) => {
  const msg = e.message || '';
  if (msg.startsWith('__IP_PICKED__:')) {
    try {
      const data = JSON.parse(msg.slice('__IP_PICKED__:'.length));
      if (data && data.host && (data.selector || data.param)) {
        customNextRules[data.host] = data;
        saveCustomRules();
        const desc = describeRule(data);
        batchStatus.textContent = `已记住 ${data.host}（${desc}）`;
        statusText.textContent = `已记住翻页规则：${desc}`;
      }
    } catch {}
  } else if (msg === '__IP_PICK_CANCEL__') {
    batchStatus.textContent = '已取消选择翻页按钮';
  }
});

document.getElementById('btnPickNext').addEventListener('click', async () => {
  stopAutoScroll();
  batchStatus.textContent = '请点击左侧网页上的“下一页 / >”（按 Esc 取消）';
  try {
    await webview.executeJavaScript(`
      (() => {
        if (window.__ipPickerCleanup) window.__ipPickerCleanup();
        let hovered = null, prevOutline = '';
        const toast = document.createElement('div');
        toast.textContent = '请点击网页上的“下一页 / >”按钮（按 Esc 取消）';
        toast.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#059669;color:#fff;padding:10px 20px;border-radius:8px;font-size:14px;font-weight:600;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,.3);';
        document.body.appendChild(toast);

        const detectUrlParam = (target) => {
          const link = target.closest('a[href]');
          if (!link || !link.href) return '';
          try {
            const cur = new URL(location.href);
            const next = new URL(link.href, location.href);
            if (cur.origin !== next.origin) return '';
            const candidates = ['p', 'page', 'pg', 'ful_iPageNumber', 'pageNumber', 'paged'];
            for (const k of candidates) {
              const nv = next.searchParams.get(k);
              if (nv && /^\\d+$/.test(nv)) {
                const cv = cur.searchParams.get(k);
                const cNum = cv && /^\\d+$/.test(cv) ? parseInt(cv, 10) : 1;
                if (parseInt(nv, 10) === cNum + 1) return k;
              }
            }
            for (const [k, nv] of next.searchParams.entries()) {
              if (!/^\\d+$/.test(nv)) continue;
              const cv = cur.searchParams.get(k);
              const cNum = cv && /^\\d+$/.test(cv) ? parseInt(cv, 10) : 1;
              if (parseInt(nv, 10) === cNum + 1 && /page|pg|^p$/i.test(k)) return k;
            }
          } catch {}
          return '';
        };

        const buildRightAnchoredSelector = (el) => {
          const target = el.closest('a, button, [role="button"]') || el;
          if (target.id) return '#' + CSS.escape(target.id);
          if (target.getAttribute('rel') === 'next') return target.tagName.toLowerCase() + '[rel="next"]';
          const aria = target.getAttribute('aria-label');
          if (aria) return target.tagName.toLowerCase() + '[aria-label="' + CSS.escape(aria) + '"]';
          const testId = target.getAttribute('data-testid');
          if (testId) return '[data-testid="' + CSS.escape(testId) + '"]';

          const parts = [];
          let cur = target, depth = 0;
          while (cur && cur.nodeType === 1 && cur !== document.body && depth < 6) {
            if (cur.id) { parts.unshift('#' + CSS.escape(cur.id)); break; }
            const tag = cur.tagName.toLowerCase();
            const parent = cur.parentElement;
            if (parent) {
              const same = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
              if (same.length > 1) {
                const idxFromRight = same.length - same.indexOf(cur);
                parts.unshift(tag + ':nth-last-of-type(' + idxFromRight + ')');
              } else {
                parts.unshift(tag);
              }
            } else {
              parts.unshift(tag);
            }
            cur = parent;
            depth++;
          }
          return parts.join(' > ');
        };

        const cleanup = () => {
          if (hovered) hovered.style.outline = prevOutline;
          toast.remove();
          document.removeEventListener('mouseover', onOver, true);
          document.removeEventListener('click', onClick, true);
          document.removeEventListener('keydown', onKey, true);
          window.__ipPickerCleanup = null;
        };
        window.__ipPickerCleanup = cleanup;

        const onOver = (ev) => {
          if (hovered) hovered.style.outline = prevOutline;
          hovered = ev.target;
          prevOutline = hovered.style.outline;
          hovered.style.outline = '3px solid #ef4444';
        };
        const onKey = (ev) => {
          if (ev.key === 'Escape') {
            cleanup();
            console.log('__IP_PICK_CANCEL__');
          }
        };
        const onClick = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const target = ev.target.closest('a, button, [role="button"]') || ev.target;
          const param = detectUrlParam(target);
          const sel = buildRightAnchoredSelector(target);
          cleanup();
          const rule = param
            ? { host: location.hostname, mode: 'urlParam', param, selector: sel }
            : { host: location.hostname, mode: 'selector', selector: sel };
          console.log('__IP_PICKED__:' + JSON.stringify(rule));

          const ok = document.createElement('div');
          ok.textContent = param
            ? ('已记住翻页规则：网址参数 ' + param + ' 每次精确 +1！')
            : '已记住翻页按钮（右侧锚定，绝不错位）！';
          ok.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#059669;color:#fff;padding:10px 20px;border-radius:8px;font-size:14px;font-weight:600;z-index:2147483647;box-shadow:0 6px 20px rgba(0,0,0,.3);';
          document.body.appendChild(ok);
          setTimeout(() => ok.remove(), 3000);
        };

        document.addEventListener('mouseover', onOver, true);
        document.addEventListener('click', onClick, true);
        document.addEventListener('keydown', onKey, true);
      })();
    `);
  } catch {
    batchStatus.textContent = '请先等待左侧网页加载完成';
  }
});

document.getElementById('btnClearPickNext').addEventListener('click', () => {
  const host = getCurrentHost();
  if (host && customNextRules[host]) {
    delete customNextRules[host];
    saveCustomRules();
    batchStatus.textContent = `已清除 ${host} 的自定义翻页规则`;
  } else {
    batchStatus.textContent = '当前网站没有指定翻页规则';
  }
});

async function tryClickLoadMore(allowPageTurn = false) {
  if (!document.getElementById('chkLoadMore').checked) return false;
  const curUrl = cleanPageUrl(webview.getURL());
  if (Date.now() - lastPageClickTime < 4500 && curUrl === lastTurnFromUrl) return false;
  if (Date.now() - lastPageClickTime < 2200) return false;

  const host = getCurrentHost();
  const rule = (host && customNextRules[host]) || null;

  if (rule && rule.mode === 'urlParam' && rule.param) {
    if (!allowPageTurn) return false;
    try {
      const u = new URL(webview.getURL());
      const cv = u.searchParams.get(rule.param);
      const curNum = (cv && /^\d+$/.test(cv)) ? parseInt(cv, 10) : 1;
      u.searchParams.set(rule.param, String(curNum + 1));
      const nextUrl = u.href;
      if (cleanPageUrl(nextUrl) !== curUrl) {
        lastPageClickTime = Date.now();
        lastTurnFromUrl = curUrl;
        bottomStableCount = 0;
        prevScrollY = -1;
        batchStatus.textContent = `精确翻页 → 第 ${curNum + 1} 页`;
        webview.loadURL(nextUrl);
        return true;
      }
    } catch {}
    return false;
  }

  const customSelector = rule ? (rule.selector || '') : '';
  const extraWords = document.getElementById('loadMoreWords').value
    .split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean);
  const exactNextWords = Array.from(new Set([
    ...extraWords,
    '>', '›', '»', '→', 'next', 'suivant', 'weiter', 'successivo', 'siguiente', 'volgende', '下一页'
  ]));

  try {
    const clicked = await webview.executeJavaScript(`
      (() => {
        const exactNextWords = ${JSON.stringify(exactNextWords)};
        const customSelector = ${JSON.stringify(customSelector)};
        const allowPageTurn = ${allowPageTurn ? 'true' : 'false'};
        const isVisible = (el) => {
          if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
          const r = el.getBoundingClientRect();
          if (r.width < 10 || r.height < 10) return false;
          const st = getComputedStyle(el);
          return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) !== 0;
        };
        const isInViewport = (el) => {
          const r = el.getBoundingClientRect();
          return r.bottom > 0 && r.top < window.innerHeight + 350;
        };
        const fireOnce = (el) => {
          if (!el) return false;
          if (window.__ipLastTurnAt && Date.now() - window.__ipLastTurnAt < 4500) return false;
          window.__ipLastTurnAt = Date.now();
          try { el.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch {}
          try {
            if (typeof el.click === 'function') el.click();
            else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            return true;
          } catch {
            return false;
          }
        };

        if (customSelector) {
          if (!allowPageTurn) return false;
          const el = document.querySelector(customSelector);
          if (el && isVisible(el) && fireOnce(el)) return '指定按钮';
          return false;
        }

        const allBtns = Array.from(document.querySelectorAll('button, a, [role="button"]'));
        const loadMoreOnly = ['加载更多', '查看更多', 'load more', 'show more', 'mostra di più', 'voir plus', 'charger plus', 'mehr laden'];
        for (const el of allBtns) {
          if (!isVisible(el) || !isInViewport(el)) continue;
          const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
          if (txt && txt.length <= 20 && loadMoreOnly.some(w => txt === w || txt.includes(w))) {
            if (fireOnce(el)) return 'load-more';
          }
        }

        if (!allowPageTurn) return false;

        const attrSelectors = [
          'a[rel="next"]',
          '[class*="pagination" i] a[aria-label*="next" i], [class*="pagination" i] button[aria-label*="next" i]',
          '[class*="pagination" i] [class*="next" i], [class*="pager" i] [class*="next" i]',
          'li.next > a, a.next[href]'
        ];
        for (const sel of attrSelectors) {
          const raw = document.querySelector(sel);
          if (!raw) continue;
          const target = raw.closest('a, button, [role="button"]') || raw;
          if (isVisible(target) && fireOnce(target)) return 'attr-next';
        }

        for (const el of allBtns) {
          if (!isVisible(el)) continue;
          const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
          if (txt && txt.length <= 12 && exactNextWords.includes(txt)) {
            if (fireOnce(el)) return 'text-next';
          }
        }

        const numEls = Array.from(document.querySelectorAll('a, button, li, span')).filter(el => {
          if (!isVisible(el) || el.children.length > 1) return false;
          return /^\\d{1,4}$/.test((el.innerText || el.textContent || '').trim());
        });
        const groups = new Map();
        for (const el of numEls) {
          const p = el.parentElement;
          if (!p) continue;
          const key = (p.tagName === 'LI' && p.parentElement) ? p.parentElement : p;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(el);
        }
        for (const [, items] of groups.entries()) {
          const uniq = Array.from(new Set(items.map(el => parseInt((el.innerText || '').trim(), 10)))).sort((a, b) => a - b);
          if (uniq.length < 3) continue;
          let consec = false;
          for (let i = 1; i < uniq.length; i++) if (uniq[i] === uniq[i - 1] + 1) consec = true;
          if (!consec) continue;

          let activeNum = null;
          for (const el of items) {
            const cls = ((el.className || '') + ' ' + (el.parentElement?.className || '')).toString().toLowerCase();
            const aria = el.getAttribute('aria-current') || el.parentElement?.getAttribute('aria-current') || '';
            if (/active|current|selected|is-current/.test(cls) || aria === 'page' || el.disabled) {
              activeNum = parseInt((el.innerText || '').trim(), 10);
              break;
            }
          }
          if (activeNum === null) {
            const bgCount = {};
            items.forEach(el => { const bg = getComputedStyle(el).backgroundColor; bgCount[bg] = (bgCount[bg] || 0) + 1; });
            const unique = items.find(el => {
              const bg = getComputedStyle(el).backgroundColor;
              return bgCount[bg] === 1 && bg !== 'rgba(0, 0, 0, 0)';
            });
            if (unique) activeNum = parseInt((unique.innerText || '').trim(), 10);
          }
          if (activeNum !== null) {
            const nextEl = items.find(el => parseInt((el.innerText || '').trim(), 10) === activeNum + 1);
            if (nextEl && fireOnce(nextEl.closest('a, button, [role="button"]') || nextEl)) return 'page-' + (activeNum + 1);
          }
        }
        return false;
      })();
    `);

    if (clicked) {
      lastPageClickTime = Date.now();
      lastTurnFromUrl = curUrl;
      bottomStableCount = 0;
      prevScrollY = -1;
      batchStatus.textContent = `已精确翻页 (${clicked})`;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function convertViaCanvas(uint8, srcMime, targetFmt, quality) {
  const blob = new Blob([uint8], { type: srcMime || 'image/png' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = blobUrl;
    });
    const w = img.naturalWidth || 1000;
    const h = img.naturalHeight || 1000;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (targetFmt === 'jpg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(img, 0, 0, w, h);
    const outMime = targetFmt === 'jpg' ? 'image/jpeg' : (targetFmt === 'webp' ? 'image/webp' : 'image/png');
    const outBlob = await new Promise(resolve => canvas.toBlob(resolve, outMime, quality));
    if (!outBlob) throw new Error('Canvas 导出失败');
    return new Uint8Array(await outBlob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

async function downloadBatch(items) {
  if (!items.length || dlRunning) return;
  const batchId = 'b_' + Date.now();
  const targetFmt = document.getElementById('outputFormat').value;
  const quality = Math.min(1, Math.max(0.4, (Number(document.getElementById('outputQuality').value) || 92) / 100));
  const dedupMd5 = document.getElementById('chkDedupMd5').checked;
  const useSubfolder = document.getElementById('chkSubfolder').checked;
  const limit = getDlConcurrency();

  await window.api.beginBatch(batchId);
  dlRunning = true;
  dlAbort = false;
  btnSaveAll.textContent = '停止下载';
  btnSaveAll.className = 'danger';
  progressWrap.style.display = 'block';
  progressBar.style.width = '0%';

  let done = 0, dup = 0, fail = 0;
  let lastError = '';
  let cursor = 0;

  const worker = async () => {
    while (cursor < items.length && !dlAbort) {
      const idx = cursor++;
      const item = items[idx];
      try {
        const fetched = await window.api.fetchImageRaw({
          url: item.url,
          fallbackUrl: item.fallbackUrl,
          referer: item.referer,
          batchId,
          dedupMd5
        });
        if (!fetched.ok) {
          fail++;
          lastError = fetched.error || 'fetch failed';
        } else if (fetched.duplicate) {
          dup++;
        } else {
          let outBuf = fetched.buffer;
          let outExt = fetched.ext;
          if (targetFmt !== 'orig' && targetFmt !== fetched.ext && fetched.ext !== 'gif') {
            try {
              outBuf = await convertViaCanvas(fetched.buffer, fetched.mime, targetFmt, quality);
              outExt = targetFmt;
            } catch {}
          }
          const subfolder = useSubfolder ? makeFolderLabel(item) : '';
          const saveRes = await window.api.saveImageFile({
            batchId,
            buffer: outBuf,
            saveDir,
            subfolder,
            filename: formatName(item, idx + 1),
            ext: outExt
          });
          if (saveRes && saveRes.ok === false) {
            fail++;
            lastError = saveRes.error || 'save failed';
          } else {
            done++;
          }
        }
      } catch (err) {
        fail++;
        lastError = err.message || String(err);
      }

      const processed = done + dup + fail;
      progressBar.style.width = `${Math.round((processed / items.length) * 100)}%`;
      const errTip = lastError ? ` | 原因: ${lastError}` : '';
      statusText.textContent = `并发 ${limit} | 进度 ${processed}/${items.length}（成功 ${done}，去重 ${dup}，失败 ${fail}${errTip}）`;

      const delayMs = getDlDelayMs();
      if (delayMs > 0 && !dlAbort) await wait(delayMs);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  await window.api.endBatch(batchId);
  dlRunning = false;
  updateCounters();
  const errTip = lastError ? ` | 最后报错: ${lastError}` : '';
  const tag = dlAbort ? '已停止' : '完成';
  statusText.textContent = `${tag}！成功 ${done} 张，去重跳过 ${dup} 张，失败 ${fail} 张${errTip}`;
}

function stopAutoScroll() {
  autoScrolling = false;
  bottomStableCount = 0;
  prevScrollY = -1;
  if (scrollTimer) {
    clearTimeout(scrollTimer);
    scrollTimer = null;
  }
  btnAutoScroll.textContent = '自动滚动';
  btnAutoScroll.className = 'primary';
}

async function autoScrollTick() {
  if (!autoScrolling) return;
  let turned = false;
  try {
    const step = getScrollStepPx();
    const info = await webview.executeJavaScript(`
      (() => {
        window.scrollBy({ top: ${step}, left: 0, behavior: 'instant' });
        const curY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
        const winH = window.innerHeight || 0;
        const docH = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
        const scrollable = docH > (winH + 180);
        const nearBottom = scrollable && (curY + winH) >= (docH - 120);
        return { curY, winH, docH, scrollable, nearBottom };
      })();
    `);

    await scanDomImages(false);

    if (info && info.nearBottom) {
      if (prevScrollY >= 0 && Math.abs(info.curY - prevScrollY) < 25) {
        bottomStableCount++;
      } else {
        bottomStableCount = 0;
      }
      prevScrollY = info.curY;
    } else {
      bottomStableCount = 0;
      prevScrollY = info ? info.curY : -1;
    }

    const allowTurn = Boolean(info && info.nearBottom && bottomStableCount >= 1);
    turned = await tryClickLoadMore(allowTurn);
  } catch {}

  if (autoScrolling) {
    const nextDelay = turned ? Math.max(3500, getScrollIntervalMs()) : getScrollIntervalMs();
    scrollTimer = setTimeout(autoScrollTick, nextDelay);
  }
}

btnAutoScroll.addEventListener('click', () => {
  if (batchRunning) {
    batchAbort = true;
    batchStatus.textContent = '正在停止批量...';
    return;
  }
  if (autoScrolling) {
    stopAutoScroll();
    return;
  }
  bottomStableCount = 0;
  prevScrollY = -1;
  autoScrolling = true;
  btnAutoScroll.textContent = '停止滚动';
  btnAutoScroll.className = 'danger';
  autoScrollTick();
});

function loadUrlAndWait(url, timeoutMs = 18000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; webview.removeEventListener('did-finish-load', finish); resolve(); } };
    webview.addEventListener('did-finish-load', finish);
    setTimeout(finish, timeoutMs);
    webview.loadURL(url);
  });
}

document.getElementById('btnOpenBatch').addEventListener('click', () => document.getElementById('batchModal').classList.add('open'));
document.getElementById('btnCloseBatch').addEventListener('click', () => document.getElementById('batchModal').classList.remove('open'));
document.getElementById('btnStartBatch').addEventListener('click', async () => {
  const urls = document.getElementById('batchUrlsInput').value
    .split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    .map(u => /^https?:\/\//i.test(u) ? u : 'https://' + u);
  if (!urls.length) return;

  const maxSteps = Number(document.getElementById('batchMaxSteps').value) || 18;
  const waitMs = (Number(document.getElementById('batchWaitSec').value) || 3) * 1000;

  document.getElementById('batchModal').classList.remove('open');
  stopAutoScroll();
  batchRunning = true;
  batchAbort = false;
  btnAutoScroll.textContent = '停止批量';
  btnAutoScroll.className = 'danger';

  for (let i = 0; i < urls.length; i++) {
    if (batchAbort) break;
    batchStatus.textContent = `批量 ${i + 1}/${urls.length}：加载中...`;
    await loadUrlAndWait(urls[i]);
    await wait(waitMs);
    await scanDomImages(true);

    let lastHeight = 0, stall = 0;
    for (let step = 0; step < maxSteps; step++) {
      if (batchAbort) break;
      batchStatus.textContent = `批量 ${i + 1}/${urls.length}：滚动 ${step + 1}/${maxSteps}`;
      const info = await webview.executeJavaScript(`
        (() => {
          window.scrollBy({ top: ${getScrollStepPx()}, left: 0, behavior: 'instant' });
          const curY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
          const winH = window.innerHeight || 0;
          const docH = Math.max(document.body.scrollHeight, document.documentElement.scrollHeight);
          return { docH, nearBottom: docH > (winH + 180) && (curY + winH) >= (docH - 120) };
        })();
      `).catch(() => ({ docH: 0, nearBottom: false }));

      await wait(getScrollIntervalMs());
      await scanDomImages(false);
      const clicked = await tryClickLoadMore(Boolean(info && info.nearBottom));
      if (clicked) { stall = 0; await wait(Math.max(3000, getScrollIntervalMs())); continue; }
      const h = info ? info.docH : 0;
      if (h === lastHeight && info.nearBottom) { stall++; if (stall >= 3) break; } else { stall = 0; lastHeight = h; }
    }
  }

  batchRunning = false;
  btnAutoScroll.textContent = '自动滚动';
  btnAutoScroll.className = 'primary';
  batchStatus.textContent = batchAbort ? '批量已停止' : `批量完成（共 ${urls.length} 页）`;
});

window.api.onImageDetected((d) => addImage(d, false));

window.api.onExternalImages((payload) => {
  const list = Array.isArray(payload.images) ? payload.images : [];
  const ref = cleanPageUrl(payload.url || '');
  const title = (payload.title || '').trim().slice(0, 45);
  if (ref && title) urlTitleCache.set(ref, title);
  list.forEach((item) => addImage({ ...item, referer: ref, pageTitle: title }, true));
  selectedSource = ref || 'all';
  statusText.textContent = `已从真 Chrome 导入 ${list.length} 张图片（已单独归为一页）`;
  renderCurrentPage();
});

btnPrevPage.addEventListener('click', () => {
  if (!pageOrder.length) return;
  if (selectedSource === 'all') {
    selectedSource = pageOrder[pageOrder.length - 1];
  } else {
    const idx = pageOrder.indexOf(selectedSource);
    if (idx > 0) selectedSource = pageOrder[idx - 1];
  }
  renderCurrentPage();
});
btnNextPage.addEventListener('click', () => {
  if (!pageOrder.length) return;
  if (selectedSource === 'all') {
    selectedSource = pageOrder[0];
  } else {
    const idx = pageOrder.indexOf(selectedSource);
    if (idx < pageOrder.length - 1) selectedSource = pageOrder[idx + 1];
  }
  renderCurrentPage();
});

document.getElementById('btnGo').addEventListener('click', () => {
  let u = urlInput.value.trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  webview.loadURL(u);
});
urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('btnGo').click(); });
document.getElementById('btnBack').addEventListener('click', () => webview.goBack());
document.getElementById('btnForward').addEventListener('click', () => webview.goForward());
document.getElementById('btnReload').addEventListener('click', () => webview.reload());
document.getElementById('btnClear').addEventListener('click', () => {
  imagesMap.clear();
  renderedKeys.clear();
  pageOrder.length = 0;
  urlTitleCache.clear();
  selectedSource = 'all';
  renderCurrentPage();
});
document.getElementById('btnScanNow').addEventListener('click', () => scanDomImages(true));

webview.addEventListener('did-navigate', (e) => {
  urlInput.value = e.url;
  bottomStableCount = 0;
  prevScrollY = -1;
  updatePickStatus();
});
webview.addEventListener('did-navigate-in-page', (e) => {
  if (e.isMainFrame && e.url && document.activeElement !== urlInput) {
    urlInput.value = e.url;
    bottomStableCount = 0;
    prevScrollY = -1;
    updatePickStatus();
  }
});
webview.addEventListener('did-finish-load', () => {
  const curUrl = cleanPageUrl(webview.getURL());
  const curTitle = safePageTitle();
  if (curUrl && curTitle) urlTitleCache.set(curUrl, curTitle);
  bottomStableCount = 0;
  prevScrollY = -1;
  updatePickStatus();
  scanDomImages(true);
});

document.getElementById('btnSelectAll').addEventListener('click', () => {
  const vis = getVisibleSorted();
  const allOn = vis.every(i => i.selected);
  vis.forEach(i => { i.selected = !allOn; });
  renderCurrentPage();
});
document.getElementById('btnInvertSel').addEventListener('click', () => {
  getVisibleSorted().forEach(i => { i.selected = !i.selected; });
  renderCurrentPage();
});

document.getElementById('btnChangeDir').addEventListener('click', async () => {
  const p = await window.api.selectFolder();
  if (p) { saveDir = p; saveDirInput.value = p; }
});
document.getElementById('btnOpenDir').addEventListener('click', () => window.api.openFolder(saveDir));
btnSaveAll.addEventListener('click', () => {
  if (dlRunning) {
    dlAbort = true;
    statusText.textContent = '正在停止下载...';
    return;
  }
  const targets = getVisibleSorted().filter(i => i.selected);
  downloadBatch(targets);
});

const filterModal = document.getElementById('filterModal');
document.getElementById('btnOpenFilter').addEventListener('click', () => filterModal.classList.add('open'));
document.getElementById('btnCloseFilter').addEventListener('click', () => filterModal.classList.remove('open'));
document.getElementById('btnPreset200').addEventListener('click', () => {
  document.getElementById('minW').value = 200; document.getElementById('minH').value = 200;
});
document.getElementById('btnPreset500').addEventListener('click', () => {
  document.getElementById('minW').value = 500; document.getElementById('minH').value = 500;
});
document.getElementById('btnResetFilter').addEventListener('click', () => {
  document.querySelectorAll('.f-ext').forEach(c => c.checked = true);
  document.getElementById('minW').value = 0; document.getElementById('maxW').value = 99999;
  document.getElementById('minH').value = 0; document.getElementById('maxH').value = 99999;
  document.getElementById('kwInclude').value = '';
  document.getElementById('kwExclude').value = '';
  document.getElementById('sortBy').value = 'order';
});
document.getElementById('btnApplyFilter').addEventListener('click', () => {
  filterState = {
    exts: new Set(Array.from(document.querySelectorAll('.f-ext:checked')).map(c => c.value)),
    minW: Number(document.getElementById('minW').value) || 0,
    maxW: Number(document.getElementById('maxW').value) || 99999,
    minH: Number(document.getElementById('minH').value) || 0,
    maxH: Number(document.getElementById('maxH').value) || 99999,
    include: document.getElementById('kwInclude').value.split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean),
    exclude: document.getElementById('kwExclude').value.split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean),
    sortBy: document.getElementById('sortBy').value
  };
  filterModal.classList.remove('open');
  renderCurrentPage();
});

document.getElementById('lightbox').addEventListener('click', () => {
  document.getElementById('lightbox').classList.remove('open');
});
