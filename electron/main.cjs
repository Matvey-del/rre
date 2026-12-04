const { app, BrowserWindow, dialog, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const APP_PORT = 3018;
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
let mainWindow;

app.setAppUserModelId('com.qnok.messenger.legacy');
app.setPath('userData', path.join(app.getPath('appData'), 'QNOK Legacy'));

function ensureUserFiles() {
  const userDir = app.getPath('userData');
  const envPath = path.join(userDir, '.env');
  const dataDir = path.join(userDir, '.data');
  fs.mkdirSync(dataDir, { recursive: true });

  // electron-builder copies this file to resources as well as app.asar.
  // Check both locations so packaged builds do not depend on asar-relative paths.
  if (!fs.existsSync(envPath)) {
    const candidates = [
      path.join(process.resourcesPath || '', '.env.example'),
      path.join(app.getAppPath(), '.env.example'),
      path.join(__dirname, '..', '.env.example'),
    ].filter(Boolean);
    const examplePath = candidates.find((candidate) => fs.existsSync(candidate));

    // Last-resort defaults keep first launch from crashing if a packager omits the template.
    let content = examplePath
      ? fs.readFileSync(examplePath, 'utf8')
      : [
          '# Telegram application credentials from https://my.telegram.org/apps',
          'TG_API_ID=REPLACE_WITH_NEW_API_ID',
          'TG_API_HASH=REPLACE_WITH_NEW_API_HASH',
          'QN_PER_STAR=4',
          `PORT=${APP_PORT}`,
          'NODE_ENV=development',
          '',
        ].join('\n');

    content = content.replace(/^PORT=.*$/m, `PORT=${APP_PORT}`)
      .replace(/^NODE_ENV=.*$/m, 'NODE_ENV=development');
    if (!/^SESSION_ENCRYPTION_KEY=/m.test(content)) {
      content += `\nSESSION_ENCRYPTION_KEY=${crypto.randomBytes(32).toString('hex')}\n`;
    }
    fs.writeFileSync(envPath, content, { encoding: 'utf8', mode: 0o600 });
  }

  process.chdir(userDir);
  process.env.PORT = String(APP_PORT);
  process.env.NODE_ENV = 'development';
  process.env.QNOK_DATA_DIR = dataDir;
  process.env.QNOK_HTTPS = '0';
  return envPath;
}

function waitForServer(attempts = 80) {
  return new Promise((resolve, reject) => {
    let count = 0;
    const check = () => {
      count += 1;
      const request = http.get(`${APP_URL}/api/health`, (response) => {
        response.resume();
        if (response.statusCode === 200) return resolve();
        retry();
      });
      request.on('error', retry);
      request.setTimeout(800, () => request.destroy());
      function retry() {
        if (count >= attempts) return reject(new Error('QNOK local server did not start.'));
        setTimeout(check, 250);
      }
    };
    check();
  });
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#101114',
    title: 'QNOK Messenger',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  await mainWindow.loadURL(APP_URL);
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const envPath = ensureUserFiles();
      await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.js')).href);
      await waitForServer();
      await createWindow();

      const envText = fs.readFileSync(envPath, 'utf8');
      if (/TG_API_ID=REPLACE_WITH_NEW_API_ID/.test(envText) || /TG_API_HASH=REPLACE_WITH_NEW_API_HASH/.test(envText)) {
        const result = await dialog.showMessageBox(mainWindow, {
          type: 'info',
          title: 'QNOK — настройка Telegram API',
          message: 'Перед входом добавь Telegram API ID и API Hash в файл настроек.',
          detail: 'Создай свежую пару на my.telegram.org/apps и вставь её в TG_API_ID и TG_API_HASH. Файл хранится локально в папке данных QNOK.',
          buttons: ['Открыть настройки', 'Позже'],
          defaultId: 0,
        });
        if (result.response === 0) await shell.openPath(envPath);
      }
    } catch (error) {
      dialog.showErrorBox('QNOK не удалось запустить', String(error && error.stack || error));
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow().catch((error) => dialog.showErrorBox('QNOK', String(error)));
  });
  app.on('window-all-closed', () => app.quit());
}
