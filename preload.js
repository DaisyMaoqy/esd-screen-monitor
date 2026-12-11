/**
 * 主窗口预加载脚本 - 安全桥
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('screenApi', {
  // 配置
  getConfig: () => ipcRenderer.invoke('get-config'),
  setConfig: (cfg) => ipcRenderer.invoke('set-config', cfg),
  restoreConfigBackup: () => ipcRenderer.invoke('restore-config-backup'),
  setAreas: (areas) => ipcRenderer.invoke('set-areas', areas),
  testLink: (opts) => ipcRenderer.invoke('test-link', opts),
  
  // 采集控制
  startCollect: () => ipcRenderer.send('collect-start'),
  stopCollect: () => ipcRenderer.send('collect-stop'),
  
  // 数据查询
  queryHistory: (opts) => ipcRenderer.invoke('query-history', opts),
  queryHistoryCount: (opts) => ipcRenderer.invoke('query-history-count', opts),
  queryAggregated: (opts) => ipcRenderer.invoke('query-aggregated', opts),
  queryStats: (opts) => ipcRenderer.invoke('query-stats', opts),
  queryEvents: (opts) => ipcRenderer.invoke('query-events', opts),
  listDevices: () => ipcRenderer.invoke('list-devices'),
  getStorageInfo: () => ipcRenderer.invoke('get-storage-info'),
  clearDb: () => ipcRenderer.invoke('clear-db'),
  openDbFolder: () => ipcRenderer.invoke('open-db-folder'),
  chooseDbFolder: () => ipcRenderer.invoke('choose-db-folder'),
  
  // 悬浮球
  toggleFloat: () => ipcRenderer.send('toggle-float'),
  
  // 监听（返回取消函数，避免重复注册导致回调叠加）
  onData: (cb) => {
    const h = (e, d) => cb(d);
    ipcRenderer.on('screen-data', h);
    return () => ipcRenderer.removeListener('screen-data', h);
  },
  onConfig: (cb) => {
    const h = (e, c) => cb(c);
    ipcRenderer.on('config', h);
    return () => ipcRenderer.removeListener('config', h);
  },
  onCollectState: (cb) => {
    const h = (e, s) => cb(s);
    ipcRenderer.on('collect-state', h);
    return () => ipcRenderer.removeListener('collect-state', h);
  },
  onError: (cb) => {
    const h = (e, m) => cb(m);
    ipcRenderer.on('app-error', h);
    return () => ipcRenderer.removeListener('app-error', h);
  },
  
  // 打开外部
  openExternal: (url) => ipcRenderer.send('open-external', url)
});
