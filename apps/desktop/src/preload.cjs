const { contextBridge, ipcRenderer } = require('electron');

// Hardened, minimal IPC surface exposed to Motion Studio's loopback renderer.
// Never exposes raw ipcRenderer, Node APIs, or arbitrary filesystem access.

contextBridge.exposeInMainWorld('motionStudioDesktop', {
  platform: process.platform,
  getRuntimeConnection: () => ipcRenderer.invoke('ms:get-runtime-connection'),
  openExternal: url => ipcRenderer.invoke('ms:open-external', String(url || '')),
  pickReferenceVideo: () => ipcRenderer.invoke('ms:pick-reference-video'),
  pickModelFile: () => ipcRenderer.invoke('ms:pick-model-file'),
  getAppInfo: () => ipcRenderer.invoke('ms:app-info'),
  setTitlebarTheme: theme => ipcRenderer.invoke('ms:set-titlebar-theme', theme === 'dark' ? 'dark' : 'light'),
  onMenuAction: handler => {
    if (typeof handler !== 'function') return () => {};
    const listener = (_event, action) => handler(action);
    ipcRenderer.on('ms:menu-action', listener);
    return () => ipcRenderer.removeListener('ms:menu-action', listener);
  }
});
