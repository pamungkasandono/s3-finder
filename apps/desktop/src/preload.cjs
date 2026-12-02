const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('s3ExplorerDesktop', {
  isDesktop: true,
  platform: process.platform,
  updater: {
    getState: () => ipcRenderer.invoke('updater:get-state'),
    checkForUpdates: () => ipcRenderer.invoke('updater:check'),
    downloadUpdate: () => ipcRenderer.invoke('updater:download'),
    installUpdate: () => ipcRenderer.invoke('updater:install'),
    openReleasePage: () => ipcRenderer.invoke('updater:open-release'),
    onStateChange: (callback) => {
      const listener = (_event, nextState) => callback(nextState);
      ipcRenderer.on('updater:state-changed', listener);
      return () => ipcRenderer.removeListener('updater:state-changed', listener);
    },
  },
});
