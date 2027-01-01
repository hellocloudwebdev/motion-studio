import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron';

// Motion Studio Desktop — own native shell wrapping our local Node 24 runtime
// and first-party agent harness (zero OpenCode runtime or UI).
// Uses Electron's bundled Node runtime via ELECTRON_RUN_AS_NODE=1 with shell: false,
// ephemeral loopback port 0, and an in-memory 32-byte CSPRNG auth token passed
// exclusively over a sandboxed contextBridge IPC call.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_NAME = 'Motion Studio';
const APP_USER_MODEL_ID = 'com.hellocloudwebdev.motion-studio';
const ICON_PATH = path.join(HERE, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);

let mainWindow = null;
let runtimeChild = null;
let runtimeOrigin = null;
let runtimeToken = null;
let shuttingDown = false;

function resolveRepoRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'motion-studio');
  }
  return path.resolve(HERE, '../../..');
}

function resolveDefaultProjectsDir() {
  if (process.env.MOTION_STUDIO_PROJECTS_DIR) return path.resolve(process.env.MOTION_STUDIO_PROJECTS_DIR);
  const devProjects = path.join(resolveRepoRoot(), 'projects');
  if (!app.isPackaged && existsSync(devProjects)) return devProjects;
  return path.join(app.getPath('documents'), 'Motion Studio Projects');
}

function startLocalRuntime() {
  const repoRoot = resolveRepoRoot();
  const entry = path.join(repoRoot, 'apps', 'local-runtime', 'src', 'server.mjs');
  if (!existsSync(entry)) {
    throw new Error('Motion Studio runtime entry not found: ' + entry);
  }
  runtimeToken = randomBytes(32).toString('hex');
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    MOTION_STUDIO_PORT: process.env.MOTION_STUDIO_PORT || '47831',
    MOTION_STUDIO_PORT_FALLBACK: '1',
    MOTION_STUDIO_TOKEN: runtimeToken,
    MOTION_STUDIO_PROJECTS_DIR: resolveDefaultProjectsDir(),
    MOTION_STUDIO_SESSIONS_DIR: process.env.MOTION_STUDIO_SESSIONS_DIR || path.join(os.homedir(), '.motion-studio-sessions')
  };

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      cwd: repoRoot,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    runtimeChild = child;
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error('Motion Studio local runtime timed out starting.\n' + output.slice(-600)));
    }, 45_000);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        runtimeOrigin = match[1];
        resolve(runtimeOrigin);
      }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('exit', code => {
      if (!runtimeOrigin) {
        clearTimeout(timer);
        reject(new Error(`Motion Studio local runtime exited (${code}).\n` + output.slice(-600)));
      } else if (!shuttingDown) {
        dialog.showErrorBox(APP_NAME, 'The local Motion Studio runtime stopped unexpectedly (exit code ' + code + ').');
      }
      runtimeChild = null;
    });
  });
}

function stopLocalRuntime() {
  shuttingDown = true;
  if (runtimeChild) {
    try { runtimeChild.kill('SIGTERM'); } catch {}
    runtimeChild = null;
  }
}

function buildAppMenu() {
  const sendAction = action => {
    mainWindow?.webContents.send('ms:menu-action', action);
  };
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Agent Chat', accelerator: 'CmdOrCtrl+N', click: () => sendAction('new-chat') },
        { label: 'New Project…', accelerator: 'CmdOrCtrl+Shift+N', click: () => sendAction('new-project') },
        { type: 'separator' },
        { label: 'Providers & API Keys…', click: () => sendAction('view-providers') },
        { label: 'Audio & Music Models…', click: () => sendAction('view-models') },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }]
    },
    {
      label: 'Studio',
      submenu: [
        { label: 'Command Palette', accelerator: 'CmdOrCtrl+K', click: () => sendAction('command-palette') },
        { label: 'Run Environment Doctor', click: () => sendAction('run-doctor') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' }
      ]
    },
    {
      label: 'View',
      submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(origin) {
  mainWindow = new BrowserWindow({
    title: APP_NAME,
    width: 1440,
    height: 900,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: '#ffffff',
    show: false,
    ...(existsSync(ICON_PATH) ? { icon: ICON_PATH } : {}),
    ...(process.platform === 'win32'
      ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#ffffff', symbolColor: '#141413', height: 48 } }
      : process.platform === 'darwin'
        ? { titleBarStyle: 'hiddenInset' }
        : {}),
    webPreferences: {
      preload: path.join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  // Restrict popups and navigation strictly to our loopback origin.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:') shell.openExternal(parsed.toString());
    } catch {}
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const parsed = new URL(targetUrl);
      if (parsed.origin !== origin) {
        event.preventDefault();
        if (parsed.protocol === 'https:') shell.openExternal(parsed.toString());
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.loadURL(origin + '/studio');
}

function registerIpc() {
  ipcMain.handle('ms:get-runtime-connection', event => {
    const senderUrl = event.senderFrame?.url || '';
    if (!runtimeOrigin || !senderUrl.startsWith(runtimeOrigin)) {
      throw new Error('Unauthorized IPC origin.');
    }
    return { origin: runtimeOrigin, token: runtimeToken };
  });
  ipcMain.handle('ms:open-external', async (_event, rawUrl) => {
    const parsed = new URL(String(rawUrl || ''));
    if (parsed.protocol !== 'https:') throw new Error('Only https:// URLs may be opened externally.');
    await shell.openExternal(parsed.toString());
    return { ok: true };
  });
  ipcMain.handle('ms:pick-reference-video', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select reference video',
      properties: ['openFile'],
      filters: [{ name: 'Videos', extensions: ['mp4', 'mov', 'webm', 'mkv'] }]
    });
    return result.canceled ? null : (result.filePaths[0] || null);
  });
  ipcMain.handle('ms:pick-model-file', async event => {
    const senderUrl = event.senderFrame?.url || '';
    if (!runtimeOrigin || !senderUrl.startsWith(runtimeOrigin)) {
      throw new Error('Unauthorized IPC origin.');
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select local model file',
      properties: ['openFile'],
      filters: [
        { name: 'Model Weights & Archives', extensions: ['onnx', 'safetensors', 'bin', 'gguf', 'pt', 'pth', 'ckpt', 'npz', 'zip', 'tar', 'gz', 'tgz', 'model'] }
      ]
    });
    return result.canceled ? null : (result.filePaths[0] || null);
  });
  ipcMain.handle('ms:app-info', () => ({
    name: APP_NAME,
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged
  }));
  ipcMain.handle('ms:set-titlebar-theme', (event, theme) => {
    const senderUrl = event.senderFrame?.url || '';
    if (!runtimeOrigin || !senderUrl.startsWith(runtimeOrigin)) {
      throw new Error('Unauthorized IPC origin.');
    }
    if (process.platform === 'win32' && mainWindow && typeof mainWindow.setTitleBarOverlay === 'function') {
      const dark = theme === 'dark';
      mainWindow.setTitleBarOverlay({
        color: dark ? '#111110' : '#ffffff',
        symbolColor: dark ? '#d4d4ce' : '#141413',
        height: 48
      });
    }
    return { ok: true };
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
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
      registerIpc();
      buildAppMenu();
      const origin = await startLocalRuntime();
      createWindow(origin);
    } catch (err) {
      dialog.showErrorBox(APP_NAME + ' Startup Failed', err?.message || String(err));
      stopLocalRuntime();
      app.quit();
    }
  });

  app.on('before-quit', stopLocalRuntime);
  app.on('window-all-closed', () => {
    stopLocalRuntime();
    if (process.platform !== 'darwin') app.quit();
  });
}
