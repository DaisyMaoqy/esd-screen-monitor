/**
 * 悬浮球预加载脚本
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('floatApi', {
  onData: (cb) => ipcRenderer.on('float-data', (e, d) => cb(d)),
  onConfig: (cb) => ipcRenderer.on('float-config', (e, c) => cb(c)),
  close: () => ipcRenderer.send('float-close'),
  openMain: () => ipcRenderer.send('float-open-main'),
  ignoreMouse: (ignore) => ipcRenderer.send('float-ignore', ignore),
  dragStart: () => ipcRenderer.send('float-drag-start'),
  dragTick: () => ipcRenderer.send('float-drag-tick'),
  dragEnd: () => ipcRenderer.send('float-drag-end'),
  resize: (h) => ipcRenderer.send('float-resize', h),
  contextMenu: () => ipcRenderer.send('float-context-menu')
});
