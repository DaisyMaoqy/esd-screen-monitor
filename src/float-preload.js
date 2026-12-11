/**
 * 悬浮球预加载脚本
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('floatApi', {
  onData: (cb) => {
    const h = (e, d) => cb(d);
    ipcRenderer.on('float-data', h);
    return () => ipcRenderer.removeListener('float-data', h);
  },
  onConfig: (cb) => {
    const h = (e, c) => cb(c);
    ipcRenderer.on('float-config', h);
    return () => ipcRenderer.removeListener('float-config', h);
  },
  close: () => ipcRenderer.send('float-close'),
  openMain: () => ipcRenderer.send('float-open-main'),
  ignoreMouse: (ignore) => ipcRenderer.send('float-ignore', ignore),
  dragStart: () => ipcRenderer.send('float-drag-start'),
  dragTick: () => ipcRenderer.send('float-drag-tick'),
  dragEnd: () => ipcRenderer.send('float-drag-end'),
  resize: (h) => ipcRenderer.send('float-resize', h),
  contextMenu: () => ipcRenderer.send('float-context-menu')
});
