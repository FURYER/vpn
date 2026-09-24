const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    getInitialData: () => ipcRenderer.invoke('get-initial-data'),
    saveProxyConfig: (config) => ipcRenderer.invoke('save-proxy-config', config),
    testProxyConnection: (config) => ipcRenderer.invoke('test-proxy-connection', config),
    addAppViaGuide: () => ipcRenderer.invoke('add-app-via-guide'),
    removeApp: (appPath) => ipcRenderer.invoke('remove-app', appPath),
    launchTargetApp: (appPath) => ipcRenderer.invoke('launch-target-app', appPath),
    onLog: (callback) => ipcRenderer.on('main-log', (_event, msg) => callback(msg))
});
