import { app, BrowserWindow, Menu, shell, dialog, type MenuItemConstructorOptions } from 'electron';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { initUpdater, scheduleStartupUpdateCheck } from './updater.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface ServerHandle {
  port: number;
  host: string;
  close: () => Promise<void>;
}

const DEFAULT_DESKTOP_PORT = 41337;

let mainWindow: BrowserWindow | null = null;
let serverHandle: ServerHandle | null = null;
let localOrigin = '';
let isQuitting = false;

app.setName('S3 Explorer');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
  }
});

function buildApplicationMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [isMac ? { role: 'close' } : { role: 'quit' }],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? [{ type: 'separator' as const }, { role: 'front' as const }]
          : [{ role: 'close' as const }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function isLocalUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).origin === localOrigin;
  } catch {
    return false;
  }
}

const LOADING_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>S3 Explorer</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      background: #13111c;
      color: #ffffff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      user-select: none;
    }
    .wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
      text-align: center;
    }
    .spinner {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      border: 2.5px solid rgba(147, 51, 234, 0.22);
      border-top-color: #9333EA;
      animation: spin 0.75s linear infinite;
    }
    .title {
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .sub {
      font-size: 12px;
      color: rgba(255, 255, 255, 0.55);
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="spinner" aria-hidden="true"></div>
    <div class="title">S3 Explorer</div>
    <div class="sub">Starting local server...</div>
  </div>
</body>
</html>`;

const LOADING_URL = `data:text/html;charset=utf-8,${encodeURIComponent(LOADING_HTML)}`;

function createMainWindow(url?: string): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#13111c',
    show: false,
    title: 'S3 Explorer',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
    }
  });

  win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    if (!isLocalUrl(targetUrl)) {
      shell.openExternal(targetUrl).catch(() => {});
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isLocalUrl(targetUrl)) {
      event.preventDefault();
      shell.openExternal(targetUrl).catch(() => {});
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.loadURL(url || LOADING_URL);
  mainWindow = win;
  return win;
}

async function startEmbeddedServer(): Promise<string> {
  const dataDir = path.join(app.getPath('userData'), 'data');
  const publicDir = app.isPackaged
    ? path.join(process.resourcesPath, 'public')
    : path.resolve(__dirname, 'public');

  // Set environment variables BEFORE importing the server module so db.ts,
  // crypto.ts, objects.ts, and session setup read the desktop paths/flags.
  process.env.NODE_ENV = 'production';
  process.env.DESKTOP_MODE = 'true';
  process.env.DESKTOP_EMBEDDED = 'true';
  process.env.DATA_DIR = dataDir;
  process.env.PUBLIC_DIR = publicDir;
  process.env.HOST = '127.0.0.1';

  const serverEntry = pathToFileURL(path.join(__dirname, 'server', 'index.js')).href;
  const serverModule = (await import(serverEntry)) as {
    startServer: (opts: {
      host: string;
      port: number;
      fallbackRandomPort: boolean;
    }) => Promise<ServerHandle>;
  };

  serverHandle = await serverModule.startServer({
    host: '127.0.0.1',
    port: DEFAULT_DESKTOP_PORT,
    fallbackRandomPort: true,
  });

  localOrigin = `http://127.0.0.1:${serverHandle.port}`;
  return localOrigin;
}

if (gotLock) {
  app.whenReady().then(async () => {
    buildApplicationMenu();
    initUpdater(() => mainWindow);
    const win = createMainWindow();
    try {
      const url = await startEmbeddedServer();
      if (!win.isDestroyed()) {
        await win.loadURL(url);
      }
      scheduleStartupUpdateCheck();
    } catch (err) {
      console.error('S3 Explorer Startup Error:', err);
      if (!win.isDestroyed()) {
        win.destroy();
      }
      dialog.showErrorBox(
        'S3 Explorer Startup Error',
        err instanceof Error ? err.stack || err.message : String(err)
      );
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && localOrigin) {
      createMainWindow(localOrigin);
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', async (event) => {
    if (isQuitting) {
      return;
    }
    if (!serverHandle) {
      return;
    }
    event.preventDefault();
    isQuitting = true;

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.destroy();
      mainWindow = null;
    }

    try {
      await serverHandle.close();
    } catch (err) {
      console.error('Error closing embedded server:', err);
    } finally {
      serverHandle = null;
      app.exit(0);
    }
  });
}
