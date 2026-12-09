'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('sift', {
  state: () => ipcRenderer.invoke('state'),
  call: (name, ...args) => ipcRenderer.invoke('call', name, args),
  on: (channel, fn) => ipcRenderer.on(channel, (_e, data) => fn(data))
});
