// 渲染层与主进程的桥接（preload 通过 contextBridge 暴露为 window.screenApi）
export const api = window.screenApi;
