const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('s3ExplorerDesktop', {
  isDesktop: true,
  platform: process.platform,
});
