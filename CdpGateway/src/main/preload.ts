import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('api', {
  // CDP 文件操作
  cdp: {
    openFile: () => ipcRenderer.invoke('cdp:openFile'),
    loadSelectedFile: (token: string) => ipcRenderer.invoke('cdp:loadSelectedFile', token),
    exportResult: (result: unknown) => ipcRenderer.invoke('cdp:exportResult', result),
    exportMultiResults: (results: unknown[]) => ipcRenderer.invoke('cdp:exportMultiResults', results),
  },
  // 模型配置
  config: {
    getAll: () => ipcRenderer.invoke('config:getAll'),
    save: (data: unknown) => ipcRenderer.invoke('config:save', data),
    testConnection: (data: unknown) => ipcRenderer.invoke('config:testConnection', data),
    listPresets: () => ipcRenderer.invoke('config:listPresets'),
    getModels: () => ipcRenderer.invoke('config:getModels'),
    saveModels: (models: unknown[]) => ipcRenderer.invoke('config:saveModels', models),
  },
  // 发送分析
  gateway: {
    send: (cdpPayload: unknown, config: unknown, promptTemplate: string) =>
      ipcRenderer.invoke('gateway:send', cdpPayload, config, promptTemplate),
    sendMulti: (cdpPayload: unknown, models: unknown[], promptTemplate: string) =>
      ipcRenderer.invoke('gateway:sendMulti', cdpPayload, models, promptTemplate),
    abort: () => ipcRenderer.invoke('gateway:abort'),
    onProgress: (cb: (msg: string) => void) => {
      ipcRenderer.removeAllListeners('gateway:progress');
      ipcRenderer.on('gateway:progress', (_ev, msg) => cb(msg));
    },
    offProgress: () => ipcRenderer.removeAllListeners('gateway:progress'),
  },
  // Prompt 模板
  prompt: {
    getDefault: () => ipcRenderer.invoke('prompt:getDefault'),
    getSaved:   () => ipcRenderer.invoke('prompt:getSaved'),
    save: (template: string) => ipcRenderer.invoke('prompt:save', template),
  },
});
