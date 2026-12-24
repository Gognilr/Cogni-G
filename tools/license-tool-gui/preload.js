'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('licenseToolApi', {
  getBootstrap: () => ipcRenderer.invoke('lt:getBootstrap'),
  checkEnv: () => ipcRenderer.invoke('lt:checkEnv'),
  unlockEmbeddedKey: (passphrase) => ipcRenderer.invoke('lt:unlockEmbeddedKey', passphrase),
  lockEmbeddedKey: () => ipcRenderer.invoke('lt:lockEmbeddedKey'),
  touchActivity: () => ipcRenderer.invoke('lt:touchActivity'),
  onKeyAutoLocked: (handler) => {
    const cb = (_event, payload) => handler(payload);
    ipcRenderer.on('lt:keyAutoLocked', cb);
    return () => ipcRenderer.removeListener('lt:keyAutoLocked', cb);
  },
  chooseKeyDir: () => ipcRenderer.invoke('lt:chooseKeyDir'),
  resetKeyDir: () => ipcRenderer.invoke('lt:resetKeyDir'),
  openKeyDir: () => ipcRenderer.invoke('lt:openKeyDir'),
  revealFile: (filePath) => ipcRenderer.invoke('lt:revealFile', filePath),
  saveCopy: (filePath) => ipcRenderer.invoke('lt:saveCopy', filePath),
  copyText: (text) => ipcRenderer.invoke('lt:copyText', text),
  readClipboard: () => ipcRenderer.invoke('lt:readClipboard'),
  listRecords: () => ipcRenderer.invoke('lt:listRecords'),
  pickLicenseFile: () => ipcRenderer.invoke('lt:pickLicenseFile'),
  verifyLicenseFile: (filePath) => ipcRenderer.invoke('lt:verifyLicenseFile', filePath),
  verifyLicenseContent: (name, content) => ipcRenderer.invoke('lt:verifyLicenseContent', { name, content }),
  issueLicense: (input) => ipcRenderer.invoke('lt:issueLicense', input),
  reissueLicense: (input) => ipcRenderer.invoke('lt:reissueLicense', input),
});
