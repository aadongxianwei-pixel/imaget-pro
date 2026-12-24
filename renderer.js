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

// 核心数据：key = 去重后的 URL
const imagesMap = new Map();
let seqCounter = 0;
let saveDir = '';
let scrollTimer = null;
let batchRunning = false;
let batchAbort = false;

let filterState = {
  exts: new Set(['jpg', 'png', 'webp', 'gif', 'svg', 'avif']),
  minW: 0, maxW: 99999,
  minH: 0, maxH: 99999,
  include: [], exclude: [],
  sortBy: 'order'
};

// 初始化
(async () => {
  saveDir = await window.api.getDefaultDir();
  saveDirInput.value = saveDir;
  updateRenamePreview();
})();

// 尝试将缩略图 URL 升级为原图（Shopify 等常见规则）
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

function getDomain(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'site'; }
}

function safePageTitle() {
  try { return (webview.getTitle() || getDomain(webview.getURL())).slice(0, 60); } catch { return 'page'; }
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

function addImage(raw) {
  if (!raw || !raw.url || !/^https?:\/\//i.test(raw.url)) return;
  const fallbackUrl = raw.url;
  const upgradedUrl = tryUpgradeUrl(fallbackUrl);
  const key = upgradedUrl;

  if (imagesMap.has(key)) {
    const ex = imagesMap.get(key);
    if (raw.width > ex.width) ex.width = raw.width;
    if (raw.height > ex.height) ex.height = raw.height;
    if (raw.mime && !ex.mime) ex.mime = raw.mime;
  } else {
    const ref = raw.referer || webview.getURL() || '';
    imagesMap.set(key, {
      order: ++seqCounter,
      url: key,
      fallbackUrl,
      mime: raw.mime || '',
      ext: getExt(key, raw.mime || ''),
      width: raw.width || 0,
      height: raw.height || 0,
      filename: getBaseFilename(key),
      referer: ref,
      domain: getDomain(ref),
      pageTitle: raw.pageTitle || safePageTitle(),
      selected: true
    });
  }
  scheduleRender();
}

function matchesFilter(img) {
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

let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function render() {
  const visible = getVisibleSorted();
  const selectedCount = visible.filter(i => i.selected).length;

  document.getElementById('countTotal').textContent = imagesMap.size;
  document.getElementById('countVisible').textContent = visible.length;
  btnSaveAll.textContent = `全部保存 (${selectedCount})`;

  grid.innerHTML = '';
  const frag = document.createDocumentFragment();

  visible.forEach((img) => {
    const card = document.createElement('div');
    card.className = `card${img.selected ? ' selected' : ''}`;
    const dim = img.width && img.height ? `${img.width}x${img.height}` : '...';

    card.innerHTML = `
      <input type="checkbox" class="card-check" ${img.selected ? 'checked' : ''} />
      <span class="card-badge">${dim}</span>
      <span class="card-ext">${img.ext}</span>
      <img src="${img.fallbackUrl}" loading="lazy" />
      <div class="card-name" title="${img.url}">${img.filename}</div>
      <div class="card-btns">
        <button class="btn-save-one">保存</button>
        <button class="btn-copy-one">复制链</button>
      </div>
    `;

    card.querySelector('.card-check').addEventListener('change', (e) => {
      img.selected = e.target.checked;
      scheduleRender();
    });

    const elImg = card.querySelector('img');
    elImg.addEventListener('load', () => {
      if (!img.width && elImg.naturalWidth) {
        img.width = elImg.naturalWidth;
        img.height = elImg.naturalHeight;
        scheduleRender();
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
    frag.appendChild(card);
  });

  grid.appendChild(frag);
}

// 通道 B：扫描 DOM（img / srcset / data-src / picture / CSS背景图）
async function scanDomImages() {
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

        document.querySelectorAll('*').forEach(el => {
          const bg = getComputedStyle(el).backgroundImage;
          if (bg && bg !== 'none') {
            const m = bg.match(/url\\(["']?([^"')]+)["']?\\)/);
            if (m && m[1]) {
              const u = toAbs(m[1]);
              if (u && u.startsWith('http')) out.push({ url: u, width: 0, height: 0 });
            }
          }
        });
        return { title: document.title, href: location.href, items: out };
      })();
    `);
    if (res && res.items) {
      res.items.forEach(item => addImage({ ...item, referer: res.href, pageTitle: res.title }));
    }
  } catch {}
}

// 自动点击“加载更多 / 下一页”
async function tryClickLoadMore() {
  if (!document.getElementById('chkLoadMore').checked) return false;
  const words = document.getElementById('loadMoreWords').value
    .split(/[,，]/).map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!words.length) return false;

  try {
    return await webview.executeJavaScript(`
      (() => {
        const words = ${JSON.stringify(words)};
        const els = Array.from(document.querySelectorAll('button, a, [role="button"]'));
        for (const el of els) {
          const rect = el.getBoundingClientRect();
          if (rect.width < 20 || rect.height < 16) continue;
          if (el.disabled) continue;
          const style = getComputedStyle(el);
          if (style.visibility === 'hidden' || style.display === 'none') continue;
          const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
          if (!txt || txt.length > 35) continue;
          if (words.some(w => txt.includes(w))) {
            const last = Number(el.dataset.__clickedAt || 0);
            if (Date.now() - last < 2500) continue;
            el.dataset.__clickedAt = String(Date.now());
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.click();
            return true;
          }
        }
        return false;
      })();
    `);
  } catch {
    return false;
  }
}

// 通过 Chromium Canvas 无依赖转换格式（支持 WebP/AVIF/SVG -> JPG/PNG/WebP）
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

// 批量下载（含 MD5 去重 + 格式转换 + 自定义重命名 + 子文件夹）
async function downloadBatch(items) {
  if (!items.length) return;
  const batchId = 'b_' + Date.now();
  const targetFmt = document.getElementById('outputFormat').value;
  const quality = Math.min(1, Math.max(0.4, (Number(document.getElementById('outputQuality').value) || 92) / 100));
  const dedupMd5 = document.getElementById('chkDedupMd5').checked;
  const useSubfolder = document.getElementById('chkSubfolder').checked;

  await window.api.beginBatch(batchId);
  btnSaveAll.disabled = true;
  progressWrap.style.display = 'block';
  progressBar.style.width = '0%';

  let done = 0, dup = 0, fail = 0;
  let cursor = 0;
  const limit = 4;

  const worker = async () => {
    while (cursor < items.length) {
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
        } else if (fetched.duplicate) {
          dup++;
        } else {
          let outBuf = fetched.buffer;
          let outExt = fetched.ext;
          if (targetFmt !== 'orig' && targetFmt !== fetched.ext && fetched.ext !== 'gif') {
            try {
              outBuf = await convertViaCanvas(fetched.buffer, fetched.mime, targetFmt, quality);
              outExt = targetFmt;
            } catch {
              // 转换失败则自动保留原图写入，避免丢文件
            }
          }
          const subfolder = useSubfolder ? (item.pageTitle || item.domain) : '';
          await window.api.saveImageFile({
            batchId,
            buffer: outBuf,
            saveDir,
            subfolder,
            filename: formatName(item, idx + 1),
            ext: outExt
          });
          done++;
        }
      } catch {
        fail++;
      }

      const processed = done + dup + fail;
      progressBar.style.width = `${Math.round((processed / items.length) * 100)}%`;
      statusText.textContent = `进度 ${processed}/${items.length}（成功 ${done}，去重跳过 ${dup}，失败 ${fail}）`;
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  await window.api.endBatch(batchId);
  btnSaveAll.disabled = false;
  statusText.textContent = `完成！成功 ${done} 张，去重跳过 ${dup} 张，失败 ${fail} 张`;
}

// 自动滚动开关
function stopAutoScroll() {
  if (scrollTimer) {
    clearInterval(scrollTimer);
    scrollTimer = null;
  }
  btnAutoScroll.textContent = '自动滚动';
  btnAutoScroll.className = 'primary';
}

btnAutoScroll.addEventListener('click', () => {
  if (batchRunning) {
    batchAbort = true;
    batchStatus.textContent = '正在停止批量...';
    return;
  }
  if (scrollTimer) {
    stopAutoScroll();
    return;
  }
  btnAutoScroll.textContent = '停止滚动';
  btnAutoScroll.className = 'danger';
  scrollTimer = setInterval(async () => {
    try {
      await webview.executeJavaScript('window.scrollBy({ top: 750, behavior: "smooth" });');
      await scanDomImages();
      await tryClickLoadMore();
    } catch {}
  }, 950);
});

// 批量 URL 队列执行
function wait(ms) { return new Promise(r => setTimeout(r, ms)); }
function loadUrlAndWait(url, timeoutMs = 18000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; webview.removeEventListener('did-finish-load', finish); resolve(); } };
    webview.addEventListener('did-finish-load', finish);
    setTimeout(finish, timeoutMs);
    webview.loadURL(url);
  });
}

document.getElementById('btnOpenBatch').addEventListener('click', () => {
  document.getElementById('batchModal').classList.add('open');
});
document.getElementById('btnCloseBatch').addEventListener('click', () => {
  document.getElementById('batchModal').classList.remove('open');
});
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
    await scanDomImages();

    let lastHeight = 0, stall = 0;
    for (let step = 0; step < maxSteps; step++) {
      if (batchAbort) break;
      batchStatus.textContent = `批量 ${i + 1}/${urls.length}：滚动 ${step + 1}/${maxSteps}`;
      await webview.executeJavaScript('window.scrollBy({ top: 900, behavior: "smooth" });').catch(() => {});
      await wait(950);
      await scanDomImages();
      const clicked = await tryClickLoadMore();
      if (clicked) { stall = 0; await wait(1200); continue; }
      const h = await webview.executeJavaScript('document.body.scrollHeight').catch(() => 0);
      if (h === lastHeight) { stall++; if (stall >= 3) break; } else { stall = 0; lastHeight = h; }
    }
  }

  batchRunning = false;
  btnAutoScroll.textContent = '自动滚动';
  btnAutoScroll.className = 'primary';
  batchStatus.textContent = batchAbort ? '批量已停止' : `批量完成（共 ${urls.length} 页）`;
});

// 监听网络抓图
window.api.onImageDetected((d) => addImage(d));

// 导航栏与面板按钮
document.getElementById('btnGo').addEventListener('click', () => {
  let u = urlInput.value.trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  webview.loadURL(u);
});
urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById('btnGo').click(); });
document.getElementById('btnBack').addEventListener('click', () => webview.goBack());
document.getElementById('btnForward').addEventListener('click', () => webview.goForward());
document.getElementById('btnReload').addEventListener('click', () => webview.reload());
document.getElementById('btnClear').addEventListener('click', () => { imagesMap.clear(); scheduleRender(); });
document.getElementById('btnScanNow').addEventListener('click', scanDomImages);

webview.addEventListener('did-navigate', (e) => { urlInput.value = e.url; });
webview.addEventListener('did-finish-load', () => { scanDomImages(); });

document.getElementById('btnSelectAll').addEventListener('click', () => {
  const vis = getVisibleSorted();
  const allOn = vis.every(i => i.selected);
  vis.forEach(i => { i.selected = !allOn; });
  scheduleRender();
});
document.getElementById('btnInvertSel').addEventListener('click', () => {
  getVisibleSorted().forEach(i => { i.selected = !i.selected; });
  scheduleRender();
});

document.getElementById('btnChangeDir').addEventListener('click', async () => {
  const p = await window.api.selectFolder();
  if (p) { saveDir = p; saveDirInput.value = p; }
});
document.getElementById('btnOpenDir').addEventListener('click', () => window.api.openFolder(saveDir));
btnSaveAll.addEventListener('click', () => {
  const targets = getVisibleSorted().filter(i => i.selected);
  downloadBatch(targets);
});

// 筛选弹窗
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
  scheduleRender();
});

// 灯箱关闭
document.getElementById('lightbox').addEventListener('click', () => {
  document.getElementById('lightbox').classList.remove('open');
});

// 接收真 Chrome 插件传回的图片
window.api.onExternalImages((payload) => {
  const list = Array.isArray(payload.images) ? payload.images : [];
  const ref = payload.url || '';
  const title = payload.title || '';
  list.forEach((item) => addImage({ ...item, referer: ref, pageTitle: title }));
  statusText.textContent = `已从真 Chrome 导入 ${list.length} 张图片（${title || ref}）`;
  renderCurrentPage();
});
