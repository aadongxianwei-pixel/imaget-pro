const { app, BrowserWindow, ipcMain, dialog, session, shell, clipboard, net, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');

// 隐藏自动化特征 + 彻底禁用后台休眠/遮挡冻结/定时器降频
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const chromeVer = process.versions.chrome || '126.0.0.0';
const majorVer = chromeVer.split('.')[0];
const CLEAN_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`;
const IMG_ACCEPT = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';
app.userAgentFallback = CLEAN_UA;

const PARTITION = 'persist:browser';
const BRIDGE_PORT = 17890;
let mainWindow;
let browserSession;

const batchStates = new Map();
const domainStrategyCache = new Map();

function getBatchState(batchId) {
  if (!batchStates.has(batchId)) {
    batchStates.set(batchId, { hashes: new Set(), usedNames: new Set() });
  }
  return batchStates.get(batchId);
}

function sanitizeName(name, maxLen = 80) {
  return String(name || 'file')
    .replace(/[<>:"/\\|?*\x00-\x1F®™©•]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, maxLen) || 'image';
}

function inferExt(url, mime) {
  const map = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
    'image/bmp': 'bmp'
  };
  if (mime && map[mime]) return map[mime];
  const m = String(url).split('?')[0].match(/\.(jpg|jpeg|png|webp|gif|svg|avif|bmp)$/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg';
}

function setHeaderCaseInsensitive(headers, targetKey, value) {
  const lower = targetKey.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) delete headers[k];
  }
  headers[targetKey] = value;
}

function startLocalBridge() {
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && req.url === '/ping') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, app: 'ImagetPro' }));
      return;
    }

    if (req.method === 'POST' && req.url === '/push-images') {
      const chunks = [];
      let total = 0;
      const MAX_BYTES = 20 * 1024 * 1024;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total <= MAX_BYTES) chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const count = Array.isArray(payload.images) ? payload.images.length : 0;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('external-images', payload);
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, received: count }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err.message }));
        }
      });
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  server.on('error', (err) => {
    console.warn('Bridge port unavailable:', err.message);
  });
  server.listen(BRIDGE_PORT, '127.0.0.1');
}

// 对主窗口和所有内置 <webview> 强制禁用后台降频 + 真实 Chrome User-Agent
app.on('web-contents-created', (_, contents) => {
  contents.setUserAgent(CLEAN_UA);
  try { contents.setBackgroundThrottling(false); } catch {}
});

function createWindow() {
  browserSession = session.fromPartition(PARTITION);
  browserSession.setUserAgent(CLEAN_UA, 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7');

  browserSession.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const reqHeaders = { ...details.requestHeaders };
    setHeaderCaseInsensitive(reqHeaders, 'User-Agent', CLEAN_UA);
    for (const k of Object.keys(reqHeaders)) {
      const lk = k.toLowerCase();
      if (lk === 'sec-ch-ua' || lk === 'sec-ch-ua-full-version-list') {
        const val = String(reqHeaders[k] || '');
        if (/electron|imaget/i.test(val)) {
          reqHeaders[k] = `"Chromium";v="${majorVer}", "Not/A)Brand";v="8", "Google Chrome";v="${majorVer}"`;
        }
      }
    }
    callback({ requestHeaders: reqHeaders });
  });

  browserSession.webRequest.onCompleted({ urls: ['<all_urls>'] }, (details) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (details.statusCode < 200 || details.statusCode >= 300) return;
    if (!/^https?:\/\//i.test(details.url)) return;

    const headers = details.responseHeaders || {};
    const ctKey = Object.keys(headers).find(k => k.toLowerCase() === 'content-type');
    const ct = ctKey ? headers[ctKey].join(';').toLowerCase() : '';
    const isImage = details.resourceType === 'image' || ct.includes('image/');
    if (!isImage) return;

    const lenKey = Object.keys(headers).find(k => k.toLowerCase() === 'content-length');
    const size = lenKey ? parseInt(headers[lenKey][0], 10) || 0 : 0;

    mainWindow.webContents.send('image-detected', {
      url: details.url,
      mime: ct.split(';')[0].trim(),
      size,
      referer: details.referrer || ''
    });
  });

  mainWindow = new BrowserWindow({
    width: 1480,
    height: 900,
    minWidth: 320,
    minHeight: 260,
    resizable: true,
    maximizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false // 关键：后台/最小化/被遮挡时绝不降频
    }
  });

  try { mainWindow.webContents.setBackgroundThrottling(false); } catch {}
  mainWindow.loadFile('index.html');
  startLocalBridge();
}

ipcMain.handle('get-default-dir', () => path.join(app.getPath('downloads'), 'ImagetPro'));

ipcMain.handle('select-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('open-folder', async (_, dirPath) => {
  if (dirPath) {
    await fs.promises.mkdir(dirPath, { recursive: true });
    await shell.openPath(dirPath);
  }
});

ipcMain.handle('copy-text', (_, text) => {
  clipboard.writeText(String(text || ''));
  return true;
});

ipcMain.handle('begin-batch', (_, batchId) => {
  batchStates.set(batchId, { hashes: new Set(), usedNames: new Set() });
  return true;
});

ipcMain.handle('end-batch', (_, batchId) => {
  batchStates.delete(batchId);
  return true;
});

async function fetchWithStrategies(target, referer) {
  let host = '';
  try { host = new URL(target).hostname; } catch {}

  const strategies = [
    () => browserSession.fetch(target, {
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': IMG_ACCEPT,
        'Referer': referer || target
      }
    }),
    () => session.defaultSession.fetch(target, {
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': IMG_ACCEPT
      },
      referrerPolicy: 'no-referrer'
    }),
    () => net.fetch(target, {
      headers: {
        'User-Agent': CLEAN_UA,
        'Accept': IMG_ACCEPT
      },
      bypassCustomProtocolHandlers: true
    })
  ];

  const preferred = host && domainStrategyCache.has(host) ? domainStrategyCache.get(host) : 0;
  const order = [preferred, ...[0, 1, 2].filter(i => i !== preferred)];

  let lastErr = 'Unknown error';
  for (const idx of order) {
    try {
      const resp = await strategies[idx]();
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const mime = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const buf = Buffer.from(await resp.arrayBuffer());
      if (buf.length === 0) {
        lastErr = 'Empty body';
        continue;
      }
      if (mime && mime.includes('text/html')) {
        lastErr = 'Got HTML instead of image';
        continue;
      }
      if (host) domainStrategyCache.set(host, idx);
      return { ok: true, buf, mime, finalUrl: target };
    } catch (err) {
      lastErr = err.message || String(err);
    }
  }
  return { ok: false, error: lastErr };
}

ipcMain.handle('fetch-image-raw', async (_, { url, fallbackUrl, referer, batchId, dedupMd5 }) => {
  const tryUrls = fallbackUrl && fallbackUrl !== url ? [url, fallbackUrl] : [url];
  let lastErr = 'Unknown error';

  for (const target of tryUrls) {
    const res = await fetchWithStrategies(target, referer);
    if (!res.ok) {
      lastErr = res.error;
      continue;
    }

    const hash = crypto.createHash('md5').update(res.buf).digest('hex');
    if (dedupMd5 && batchId) {
      const st = getBatchState(batchId);
      if (st.hashes.has(hash)) {
        return { ok: true, duplicate: true, hash };
      }
      st.hashes.add(hash);
    }

    return {
      ok: true,
      duplicate: false,
      buffer: res.buf,
      mime: res.mime,
      ext: inferExt(res.finalUrl, res.mime),
      hash,
      finalUrl: res.finalUrl
    };
  }
  return { ok: false, error: lastErr };
});

ipcMain.handle('save-image-file', async (_, { batchId, buffer, saveDir, subfolder, filename, ext }) => {
  try {
    const targetDir = subfolder ? path.join(saveDir, sanitizeName(subfolder, 50)) : saveDir;
    await fs.promises.mkdir(targetDir, { recursive: true });

    const st = batchId ? getBatchState(batchId) : { usedNames: new Set() };
    const safeBase = sanitizeName(filename, 80);
    const safeExt = (ext || 'jpg').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';

    let finalName = `${safeBase}.${safeExt}`;
    let idx = 1;
    while (st.usedNames.has(finalName.toLowerCase()) || fs.existsSync(path.join(targetDir, finalName))) {
      finalName = `${safeBase}_${idx++}.${safeExt}`;
    }
    st.usedNames.add(finalName.toLowerCase());

    const fullPath = path.join(targetDir, finalName);
    await fs.promises.writeFile(fullPath, Buffer.from(buffer));
    return { ok: true, path: fullPath };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

app.whenReady().then(() => {
  // 防止 Windows 系统自动挂起本软件进程
  try { powerSaveBlocker.start('prevent-app-suspension'); } catch {}
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
