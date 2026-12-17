const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('stepcodeDesktop', {
  command: (action, value) => ipcRenderer.send('bridge-command', action, value),
  listen: handler => ipcRenderer.on('bridge-view', (_event, data) => handler(data)),
});
