const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  openPdfDialog: () => ipcRenderer.invoke('open-pdf-dialog'),
  parsePdf: (filePath) => ipcRenderer.invoke('parse-pdf', filePath),
  saveStatements: (data) => ipcRenderer.invoke('save-statements', data),
  loadStatements: () => ipcRenderer.invoke('load-statements')
});
