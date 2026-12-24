const { app, BrowserWindow, ipcMain, dialog, session, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const PARTITION = 'persist:browser';
let mainWindow;
let browserSession;

// 按批次记录 MD5 与文件名，避免重名和内容重复
const batchStates = new Map();

function getBatchState(batchId) {
  if (!batchStates.has(batchId)) {
    batchStates.set(batchId, { hashes: new Set(), usedNames: new Set() });
  }
  return batchStates.get(batchId);
}

function sanitizeName(name) {
  return String(name || 'file')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\.+$/g, '')
    .trim()
    .slice(0, 120) || 'image';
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

function createWindow() {
  browserSession = session.fromPartition(PARTITION);

  // 通道 A：网络拦截嗅探图片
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
    minWidth: 1100,
    minHeight: 700,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile('index.html');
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

// 拉取原图（携带 Cookie 和 Referer，升级图失败时自动回退原 URL）
ipcMain.handle('fetch-image-raw', async (_, { url, fallbackUrl, referer, batchId, dedupMd5 }) => {
  const tryUrls = fallbackUrl && fallbackUrl !== url ? [url, fallbackUrl] : [url];
  let lastErr = 'Unknown error';

  for (const target of tryUrls) {
    try {
      const resp = await browserSession.fetch(target, {
        headers: { Referer: referer || target }
      });
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const mime = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (mime && !mime.startsWith('image/') && mime !== 'application/octet-stream') {
        lastErr = `Not image: ${mime}`;
        continue;
      }

      const buf = Buffer.from(await resp.arrayBuffer());
      const hash = crypto.createHash('md5').update(buf).digest('hex');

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
        buffer: buf,
        mime,
        ext: inferExt(target, mime),
        hash,
        finalUrl: target
      };
    } catch (err) {
      lastErr = err.message;
    }
  }
  return { ok: false, error: lastErr };
});

// 写入磁盘（自动创建子文件夹、自动防重名）
ipcMain.handle('save-image-file', async (_, { batchId, buffer, saveDir, subfolder, filename, ext }) => {
  const targetDir = subfolder ? path.join(saveDir, sanitizeName(subfolder)) : saveDir;
  await fs.promises.mkdir(targetDir, { recursive: true });

  const st = batchId ? getBatchState(batchId) : { usedNames: new Set() };
  const safeBase = sanitizeName(filename);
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
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});