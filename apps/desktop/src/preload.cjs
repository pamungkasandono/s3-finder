const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('s3FinderDesktop', {
  isDesktop: true,
  platform: process.platform,
  updater: {
    getState: () => ipcRenderer.invoke('updater:get-state'),
    checkForUpdates: () => ipcRenderer.invoke('updater:check'),
    downloadUpdate: () => ipcRenderer.invoke('updater:download'),
    cancelDownload: () => ipcRenderer.invoke('updater:cancel'),
    installUpdate: () => ipcRenderer.invoke('updater:install'),
    openReleasePage: () => ipcRenderer.invoke('updater:open-release'),
    onStateChange: (callback) => {
      const listener = (_event, nextState) => callback(nextState);
      ipcRenderer.on('updater:state-changed', listener);
      return () => ipcRenderer.removeListener('updater:state-changed', listener);
    },
  },
  vault: {
    onLocked: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('vault:locked', listener);
      return () => ipcRenderer.removeListener('vault:locked', listener);
    },
  },
  downloads: {
    getState: () => ipcRenderer.invoke('downloads:get-state'),
    cancelAll: () => ipcRenderer.invoke('downloads:cancel-all'),
    onStateChange: (callback) => {
      const listener = (_event, nextState) => callback(nextState);
      ipcRenderer.on('downloads:state-changed', listener);
      return () => ipcRenderer.removeListener('downloads:state-changed', listener);
    },
  },
});
