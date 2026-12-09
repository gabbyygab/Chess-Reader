const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  storeGet: () => ipcRenderer.invoke('store:get'),
  storeSet: (s) => ipcRenderer.invoke('store:set', s),
  storeSetSync: (s) => ipcRenderer.sendSync('store:setSync', s),
  dataDir: () => ipcRenderer.invoke('data:dir'),
  openDataDir: () => ipcRenderer.invoke('data:open'),
  pickPdf: () => ipcRenderer.invoke('pdf:pick'),
  importPdf: (p) => ipcRenderer.invoke('pdf:import', p),
  readPdf: (id) => ipcRenderer.invoke('pdf:read', id),
  removePdf: (id) => ipcRenderer.invoke('pdf:remove', id),
  openText: () => ipcRenderer.invoke('text:open'),
  saveText: (defaultName, text) => ipcRenderer.invoke('text:save', { defaultName, text }),
  sfInfo: () => ipcRenderer.invoke('sf:info'),
  sfAnalyze: (o) => ipcRenderer.invoke('sf:analyze', o),
  sfStop: () => ipcRenderer.invoke('sf:stop'),
  onSf: (cb) => ipcRenderer.on('sf:info', (_e, m) => cb(m)),
  pathForFile: (f) => webUtils.getPathForFile(f),
});
