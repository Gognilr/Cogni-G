import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('api', {
  locale: {
    dictionary: () => ipcRenderer.invoke('locale:dictionary'),
    setLanguage: (language: string) => ipcRenderer.invoke('locale:setLanguage', language),
  },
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
    prepare: (cdpPayload: unknown, models: unknown[]) => ipcRenderer.invoke('gateway:prepare', cdpPayload, models),
    // 提示词不再由网关传：它已经在 .cdp 的 request.messages 里，由主程序生成。
    send: (cdpPayload: unknown, config: unknown, approval: unknown) =>
      ipcRenderer.invoke('gateway:send', cdpPayload, config, approval),
    sendMulti: (cdpPayload: unknown, models: unknown[], approval: unknown) =>
      ipcRenderer.invoke('gateway:sendMulti', cdpPayload, models, approval),
    abort: () => ipcRenderer.invoke('gateway:abort'),
    onProgress: (cb: (msg: string) => void) => {
      ipcRenderer.removeAllListeners('gateway:progress');
      ipcRenderer.on('gateway:progress', (_ev, msg) => cb(msg));
    },
    offProgress: () => ipcRenderer.removeAllListeners('gateway:progress'),
  },
  // 统一出网台账（只读，形态字段；正文与密钥从不落盘）
  audit: {
    list: (limit?: number) => ipcRenderer.invoke('audit:list', limit),
    path: () => ipcRenderer.invoke('audit:path'),
  },
  // Prompt 模板
  prompt: {
    getDefault: () => ipcRenderer.invoke('prompt:getDefault'),
    getSaved:   () => ipcRenderer.invoke('prompt:getSaved'),
    save: (template: string) => ipcRenderer.invoke('prompt:save', template),
  },
});
