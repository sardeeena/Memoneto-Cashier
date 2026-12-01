import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, ipcMain } from 'electron';
import {
  createRedactedLogger,
  ensurePersistentDirectories,
  ManagedServiceSupervisor,
  resolvePersistentAppPaths,
} from './lifecycle';

let mainWindow: BrowserWindow | null = null;
let supervisor: ManagedServiceSupervisor | null = null;

const LOCAL_SERVER_PORT = Number(process.env.MOMENTO_LOCAL_SERVER_PORT || 4000);
const WEB_PORT = Number(process.env.MOMENTO_WEB_PORT || 3000);
const LOCAL_UI_URL = process.env.MOMENTO_UI_URL || `http://127.0.0.1:${WEB_PORT}`;
const NETWORK_MODE = process.env.MOMENTO_NETWORK_MODE || 'lan';

function resolveWorkspaceRoot(): string {
  if (app.isPackaged) {
    const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    return resPath || app.getAppPath();
  }
  return path.resolve(__dirname, '../../..');
}

function buildErrorPageDataUrl(title: string, details: string, logPath: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>MOMENTO Startup Recovery</title>
<style>
  body { font-family: system-ui, sans-serif; background: #1c1917; color: #f5f5f4; display:flex; align-items:center; justify-content:center; height:100vh; margin:0; }
  .card { max-width: 540px; background: #292524; border: 1px solid #44403c; border-radius: 16px; padding: 28px; }
  h1 { font-size: 18px; margin: 0 0 8px; color: #fbbf24; }
  p { font-size: 13px; color: #d6d3d1; line-height: 1.5; }
  code { display:block; margin-top:12px; padding:10px; background:#0c0a09; border-radius:8px; font-size:11px; word-break:break-all; }
</style></head>
<body>
  <div class="card">
    <h1>${esc(title)}</h1>
    <p>${esc(details)}</p>
    <code>Log File: ${esc(logPath)}</code>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function createMainWindow(logFilePath: string) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'MOMENTO — Café POS & Management System',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(LOCAL_UI_URL) && !targetUrl.startsWith('data:text/html')) {
      event.preventDefault();
    }
  });

  return {
    loadReadyUrl: () => mainWindow?.loadURL(LOCAL_UI_URL),
    loadError: (title: string, details: string) =>
      mainWindow?.loadURL(buildErrorPageDataUrl(title, details, logFilePath)),
  };
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const paths = resolvePersistentAppPaths(app.getPath('userData'));
    ensurePersistentDirectories(paths);
    const logger = createRedactedLogger(paths.logFilePath);
    const workspaceRoot = resolveWorkspaceRoot();

    const winCtrl = createMainWindow(paths.logFilePath);

    supervisor = new ManagedServiceSupervisor({
      logFilePath: paths.logFilePath,
      maxRestarts: 5,
      onCriticalFailure: (svc, reason) => {
        logger.log('ERROR', `Critical failure in ${svc}: ${reason}`);
        void winCtrl.loadError(
          'MOMENTO Local Service Interrupted',
          `Service "${svc}" failed to recover automatically (${reason}). Please inspect the desktop log and restart MOMENTO.`
        );
      },
    });

    if (process.env.MOMENTO_DESKTOP_EXTERNAL_SERVICES !== 'true') {
      const nodeExec = process.execPath;
      const useCompiledServer = fs.existsSync(path.join(workspaceRoot, 'apps/local-server/dist/index.js'));
      const localServerEntry = useCompiledServer
        ? [path.join(workspaceRoot, 'apps/local-server/dist/index.js')]
        : [path.join(workspaceRoot, 'node_modules/tsx/dist/cli.mjs'), path.join(workspaceRoot, 'apps/local-server/src/index.ts')];

      const sharedEnv: Record<string, string | undefined> = {
        ELECTRON_RUN_AS_NODE: '1',
        MOMENTO_DB_PATH: process.env.MOMENTO_DB_PATH || paths.dbPath,
        MOMENTO_BACKUP_DIR: process.env.MOMENTO_BACKUP_DIR || paths.backupDir,
        MOMENTO_NETWORK_MODE: NETWORK_MODE,
        MOMENTO_LOCAL_SERVER_PORT: String(LOCAL_SERVER_PORT),
        MOMENTO_DEVICE_ID: process.env.MOMENTO_DEVICE_ID || 'pos-cashier-01',
      };

      supervisor.register({
        name: 'local-server',
        command: nodeExec,
        args: localServerEntry,
        cwd: workspaceRoot,
        env: sharedEnv,
        healthUrl: `http://127.0.0.1:${LOCAL_SERVER_PORT}/api/health`,
      });

      const standaloneWeb = path.join(workspaceRoot, '.next/standalone/server.js');
      const nextBin = path.join(workspaceRoot, 'node_modules/next/dist/bin/next');
      const webArgs = fs.existsSync(standaloneWeb)
        ? [standaloneWeb]
        : [nextBin, 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'];

      supervisor.register({
        name: 'web-ui',
        command: nodeExec,
        args: webArgs,
        cwd: workspaceRoot,
        env: { ...sharedEnv, PORT: String(WEB_PORT), HOSTNAME: '127.0.0.1' },
        healthUrl: `${LOCAL_UI_URL}/api/health`,
      });
    }

    ipcMain.handle('momento:get-runtime', () => ({
      platform: process.platform,
      isElectron: true,
      localServerUrl: `http://127.0.0.1:${LOCAL_SERVER_PORT}`,
      uiUrl: LOCAL_UI_URL,
      dbPath: paths.dbPath,
      backupDir: paths.backupDir,
      logFilePath: paths.logFilePath,
      openAtLogin: app.getLoginItemSettings().openAtLogin,
      services: supervisor?.getStatus() || [],
    }));

    ipcMain.handle('momento:set-autostart', (_event, enabled: unknown) => {
      const openAtLogin = Boolean(enabled);
      app.setLoginItemSettings({ openAtLogin });
      return { openAtLogin: app.getLoginItemSettings().openAtLogin };
    });

    ipcMain.handle('momento:restart-services', async () => {
      if (!supervisor) return { ok: false };
      await supervisor.stopAll();
      await supervisor.startAllOrdered();
      supervisor.startHealthMonitor(15_000);
      await winCtrl.loadReadyUrl();
      return { ok: true, services: supervisor.getStatus() };
    });

    try {
      await supervisor.startAllOrdered();
      supervisor.startHealthMonitor(15_000);
      await winCtrl.loadReadyUrl();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown startup error';
      logger.log('ERROR', `Desktop startup failed: ${msg}`);
      await winCtrl.loadError(
        'MOMENTO Startup Failed',
        `Unable to start required local café services: ${msg}`
      );
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        const recreated = createMainWindow(paths.logFilePath);
        void recreated.loadReadyUrl();
      }
    });
  });

  let quitting = false;
  app.on('before-quit', (event: unknown) => {
    if (!quitting && supervisor) {
      quitting = true;
      (event as { preventDefault?: () => void }).preventDefault?.();
      void supervisor.stopAll().finally(() => {
        app.exit(0);
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
