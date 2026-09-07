const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
    launchApp: (appPath, proxyUrl) => ipcRenderer.invoke('launch-app', { appPath, proxyUrl }),
    checkProxy: (proxyUrl) => ipcRenderer.invoke('check-proxy', { proxyUrl }),
    getProxySettings: () => ipcRenderer.invoke('get-proxy-settings'),
    saveProxySettings: (cfg) => ipcRenderer.invoke('save-proxy-settings', cfg),
    minimize: () => ipcRenderer.send('win-min'),
    close: () => ipcRenderer.send('win-close'),
});
