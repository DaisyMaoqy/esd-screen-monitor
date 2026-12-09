/**
 * 主窗口预加载脚本 - 安全桥
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('screenApi', {
  // 配置
  getConfig: () => ipcRenderer.invoke('get-config'),
  setConfig: (cfg) => ipcRenderer.send('set-config', cfg),
  restoreConfigBackup: () => ipcRenderer.invoke('restore-config-backup'),
  setAreas: (areas) => ipcRenderer.send('set-areas', areas),
  testLink: (opts) => ipcRenderer.invoke('test-link', opts),
  
  // 采集控制
  startCollect: () => ipcRenderer.send('collect-start'),
  stopCollect: () => ipcRenderer.send('collect-stop'),
  
  // 数据查询
  queryHistory: (opts) => ipcRenderer.invoke('query-history', opts),
  queryHistoryCount: (opts) => ipcRenderer.invoke('query-history-count', opts),
  queryAggregated: (opts) => ipcRenderer.invoke('query-aggregated', opts),
  queryStats: (opts) => ipcRenderer.invoke('query-stats', opts),
  listDevices: () => ipcRenderer.invoke('list-devices'),
  getStorageInfo: () => ipcRenderer.invoke('get-storage-info'),
  clearDb: () => ipcRenderer.invoke('clear-db'),
  openDbFolder: () => ipcRenderer.invoke('open-db-folder'),
  chooseDbFolder: () => ipcRenderer.invoke('choose-db-folder'),
  
  // 悬浮球
  toggleFloat: () => ipcRenderer.send('toggle-float'),
  
  // 监听
  onData: (cb) => ipcRenderer.on('screen-data', (e, d) => cb(d)),
  onConfig: (cb) => ipcRenderer.on('config', (e, c) => cb(c)),
  onCollectState: (cb) => ipcRenderer.on('collect-state', (e, s) => cb(s)),
  onError: (cb) => ipcRenderer.on('app-error', (e, m) => cb(m)),
  
  // 打开外部
  openExternal: (url) => ipcRenderer.send('open-external', url)
});
