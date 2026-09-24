const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { loadConfig, saveConfig, resolveProxy, buildEnv, buildProxyUrl } = require('./proxy-config');
const { startLocalForwarder, getLocalPort, stopLocalForwarder, setLogCallback } = require('./local-forwarder');
const { spawn } = require('child_process');
const { fetch: undiciFetch, ProxyAgent } = require('undici');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';

const PRELOAD_PATH = path.resolve(__dirname, 'proxy-preload.mjs');
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1';
const APPS_LIST_FILE = path.join(__dirname, 'apps-list.json');

function getAppsList() {
    try {
        if (fs.existsSync(APPS_LIST_FILE)) {
            const data = JSON.parse(fs.readFileSync(APPS_LIST_FILE, 'utf8'));
            if (Array.isArray(data)) return data;
        }
    } catch (e) {}
    return [];
}

function saveAppsList(list) {
    try {
        fs.writeFileSync(APPS_LIST_FILE, JSON.stringify(list, null, 2), 'utf8');
    } catch (e) {}
}

function hashCode(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash |= 0;
    }
    return Math.abs(hash);
}

let mainWindow = null;
let tray = null;
let isQuitting = false;

// Push a log message to the renderer's status log
function uiLog(msg) {
    console.log(msg);
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('main-log', msg);
    }
}

function showMainWindow() {
    if (!mainWindow) {
        createWindow();
    } else {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    }
}

function createTray() {
    const iconPath = path.join(__dirname, 'assets', 'icon.png');
    let trayIcon = nativeImage.createFromPath(iconPath);
    if (trayIcon.isEmpty()) {
        trayIcon = nativeImage.createEmpty();
    }

    tray = new Tray(trayIcon);
    tray.setToolTip('Generic Proxy Wrapper');

    const contextMenu = Menu.buildFromTemplate([
        {
            label: 'Open Proxy Wrapper',
            click: () => showMainWindow()
        },
        { type: 'separator' },
        {
            label: 'Quit',
            click: () => {
                isQuitting = true;
                stopLocalForwarder();
                app.quit();
            }
        }
    ]);

    tray.setContextMenu(contextMenu);

    tray.on('click', () => {
        if (mainWindow && mainWindow.isVisible()) {
            mainWindow.hide();
        } else {
            showMainWindow();
        }
    });

    tray.on('double-click', () => {
        showMainWindow();
    });
}

function createWindow() {
    const startMinimized = process.argv.includes('--minimized') || process.argv.includes('--hidden');

    mainWindow = new BrowserWindow({
        width: 950,
        height: 780,
        show: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        },
        autoHideMenuBar: true,
        title: 'Generic Proxy Wrapper - Guide & Launcher',
        icon: path.join(__dirname, 'assets', 'icon.png')
    });

    mainWindow.loadFile(path.join(__dirname, 'index.html'));

    mainWindow.once('ready-to-show', () => {
        if (!startMinimized) {
            mainWindow.show();
        }
    });

    mainWindow.on('close', (event) => {
        if (!isQuitting) {
            event.preventDefault();
            mainWindow.hide();
        }
    });
}

app.whenReady().then(async () => {
    const config = loadConfig();
    if (config.host && config.port) {
        try {
            await startLocalForwarder(config);
        } catch (e) {
            console.error('Failed to start local forwarder on launch:', e);
        }
    }

    createTray();
    createWindow();

    // Wire forwarder logs → UI status log
    setLogCallback(uiLog);

    app.on('activate', () => {
        showMainWindow();
    });
});

app.on('before-quit', () => {
    isQuitting = true;
});

app.on('window-all-closed', () => {
    // Keep running in tray; do not quit when window is closed
});

// IPC handlers
ipcMain.handle('get-initial-data', () => {
    const config = loadConfig();
    const appsList = getAppsList();
    return { config, appsList };
});

ipcMain.handle('save-proxy-config', async (event, newConfig) => {
    const saved = saveConfig(newConfig);
    if (newConfig.host && newConfig.port) {
        try {
            await startLocalForwarder(newConfig);
        } catch (e) {
            console.error('Failed to restart local forwarder with new config:', e);
        }
    } else {
        stopLocalForwarder();
    }
    return saved;
});

ipcMain.handle('test-proxy-connection', async (event, config) => {
    const { buildProxyUrl } = require('./proxy-config');
    const net = require('net');

    const host = (config.host || '').trim();
    const port = Number(config.port);

    if (!host || !port) {
        return { success: false, message: 'Invalid proxy host or port' };
    }

    return new Promise((resolve) => {
        const startTime = Date.now();
        const socket = new net.Socket();
        const TIMEOUT = 4000;

        socket.setTimeout(TIMEOUT);

        socket.connect(port, host, () => {
            const latency = Date.now() - startTime;
            socket.destroy();
            resolve({ success: true, latency });
        });

        socket.on('error', (err) => {
            socket.destroy();
            resolve({ success: false, message: err.message });
        });

        socket.on('timeout', () => {
            socket.destroy();
            resolve({ success: false, message: 'Connection timed out' });
        });
    });
});

ipcMain.handle('add-app-via-guide', async () => {
    const filters = IS_WIN
        ? [
            { name: 'Executables & Scripts', extensions: ['exe', 'js', 'mjs', 'bat', 'cmd', 'py', 'jar'] },
            { name: 'All Files', extensions: ['*'] }
          ]
        : IS_MAC
        ? [
            { name: 'Applications & Scripts', extensions: ['app', 'command', 'sh', 'js', 'mjs', 'py', 'jar', 'bash', 'zsh'] },
            { name: 'All Files', extensions: ['*'] }
          ]
        : [
            { name: 'Scripts & Executables', extensions: ['js', 'mjs', 'py', 'jar', 'sh'] },
            { name: 'All Files', extensions: ['*'] }
          ];

    const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Select Application or Script via Guide',
        properties: IS_MAC ? ['openFile', 'openDirectory'] : ['openFile'],
        filters
    });

    if (!result.canceled && result.filePaths.length > 0) {
        const filePath = result.filePaths[0];
        let list = getAppsList();
        if (!list.includes(filePath)) {
            list.push(filePath);
            saveAppsList(list);
        }
        return list;
    }
    return null;
});

ipcMain.handle('remove-app', (event, appPath) => {
    let list = getAppsList();
    list = list.filter(p => p !== appPath);
    saveAppsList(list);
    return list;
});

/**
 * On macOS, a .app bundle is a directory — you cannot spawn it directly.
 * Read CFBundleExecutable from Info.plist to find the official binary inside
 * Contents/MacOS/ so we can spawn it directly with proxy flags and env.
 */
function getMacBinary(appBundlePath) {
    try {
        const plistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
        if (fs.existsSync(plistPath)) {
            const content = fs.readFileSync(plistPath, 'utf8');
            const match = content.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/);
            if (match && match[1]) {
                const execPath = path.join(appBundlePath, 'Contents', 'MacOS', match[1].trim());
                if (fs.existsSync(execPath)) return execPath;
            }
        }
    } catch (e) {}

    const macosDir = path.join(appBundlePath, 'Contents', 'MacOS');
    try {
        if (fs.existsSync(macosDir)) {
            const files = fs.readdirSync(macosDir).filter(f => !f.startsWith('.'));
            if (files.length > 0) {
                const baseName = path.basename(appBundlePath, '.app').toLowerCase();
                const matched = files.find(f => f.toLowerCase() === baseName);
                return path.join(macosDir, matched || files[0]);
            }
        }
    } catch (e) {}
    return null;
}

/**
 * On macOS, launch a script or command inside a visible Terminal.app window
 * with all proxy environment variables explicitly exported.
 */
function launchInMacTerminal(commandOrScript, workingDir, env) {
    const envExports = [];
    if (env.HTTP_PROXY) envExports.push(`export HTTP_PROXY=${JSON.stringify(env.HTTP_PROXY)}`);
    if (env.HTTPS_PROXY) envExports.push(`export HTTPS_PROXY=${JSON.stringify(env.HTTPS_PROXY)}`);
    if (env.ALL_PROXY) envExports.push(`export ALL_PROXY=${JSON.stringify(env.ALL_PROXY)}`);
    if (env.http_proxy) envExports.push(`export http_proxy=${JSON.stringify(env.http_proxy)}`);
    if (env.https_proxy) envExports.push(`export https_proxy=${JSON.stringify(env.https_proxy)}`);
    if (env.all_proxy) envExports.push(`export all_proxy=${JSON.stringify(env.all_proxy)}`);
    if (env.NO_PROXY) envExports.push(`export NO_PROXY=${JSON.stringify(env.NO_PROXY)}`);
    if (env.no_proxy) envExports.push(`export no_proxy=${JSON.stringify(env.no_proxy)}`);
    if (env.NODE_OPTIONS) envExports.push(`export NODE_OPTIONS=${JSON.stringify(env.NODE_OPTIONS)}`);

    const cwd = workingDir || process.cwd();
    const exportPrefix = envExports.length > 0 ? envExports.join('; ') + '; ' : '';
    const shellCommand = `cd ${JSON.stringify(cwd)} && ${exportPrefix}${commandOrScript}`;

    const appleScript = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(shellCommand)}\nend tell`;

    const child = spawn('osascript', ['-e', appleScript], {
        detached: true,
        stdio: 'ignore'
    });
    child.unref();
    return child.pid;
}


ipcMain.handle('launch-target-app', async (event, appPath) => {
    if (!appPath || !fs.existsSync(appPath)) {
        return { success: false, message: `File not found: ${appPath}` };
    }

    // Auto-resolve directory (e.g. deepseek-harness folder) to its startup script
    let targetApp = appPath;
    try {
        if (fs.statSync(appPath).isDirectory()) {
            if (IS_MAC) {
                if (fs.existsSync(path.join(appPath, 'start.command'))) {
                    targetApp = path.join(appPath, 'start.command');
                } else if (fs.existsSync(path.join(appPath, 'start.sh'))) {
                    targetApp = path.join(appPath, 'start.sh');
                } else if (fs.existsSync(path.join(appPath, 'run.sh'))) {
                    targetApp = path.join(appPath, 'run.sh');
                }
            } else if (IS_WIN) {
                if (fs.existsSync(path.join(appPath, 'start.bat'))) {
                    targetApp = path.join(appPath, 'start.bat');
                } else if (fs.existsSync(path.join(appPath, 'start.cmd'))) {
                    targetApp = path.join(appPath, 'start.cmd');
                }
            }
        }
    } catch (e) {}

    const config = loadConfig();
    const proxyUrl = resolveProxy(); // e.g. http://user:pass@host:port
    const proxyEnv = proxyUrl ? buildEnv(proxyUrl) : { NO_PROXY: DEFAULT_NO_PROXY };
    const env = Object.assign({}, process.env, proxyEnv);

    const lowerPath = targetApp.toLowerCase();

    // ── Node.js scripts ────────────────────────────────────────────────────────
    const isNodeApp = lowerPath.endsWith('.js') ||
                      lowerPath.endsWith('.mjs') ||
                      lowerPath.includes('node.exe');

    // ── Browser detection (Windows + macOS) ───────────────────────────────────
    const isBrowserApp = IS_WIN
        ? (lowerPath.includes('browser.exe') ||
           lowerPath.includes('chrome.exe') ||
           lowerPath.includes('msedge.exe') ||
           lowerPath.includes('brave.exe') ||
           lowerPath.includes('vivaldi.exe'))
        : (lowerPath.includes('google chrome.app') ||
           lowerPath.includes('chromium.app') ||
           lowerPath.includes('microsoft edge.app') ||
           lowerPath.includes('brave browser.app') ||
           lowerPath.includes('vivaldi.app') ||
           lowerPath.includes('firefox.app') ||
           // Direct binary inside .app bundle
           lowerPath.includes('/contents/macos/google chrome') ||
           lowerPath.includes('/contents/macos/chromium') ||
           lowerPath.includes('/contents/macos/brave browser'));

    // ── Console / terminal apps ────────────────────────────────────────────────
    const isConsoleApp = IS_WIN
        ? (lowerPath.includes('pwsh.exe') ||
           lowerPath.includes('powershell.exe') ||
           lowerPath.includes('cmd.exe'))
        : false;

    // ── Electron-based apps ───────────────────────────────────────────────────
    const isElectronApp = lowerPath.includes('antigravity') ||
                          lowerPath.includes('electron') ||
                          lowerPath.includes('vscode') ||
                          lowerPath.includes('cursor') ||
                          (IS_WIN && (lowerPath.includes('electron.exe')));

    // ── macOS .app bundle ─────────────────────────────────────────────────────
    const isMacAppBundle = IS_MAC && lowerPath.endsWith('.app');

    // ── macOS terminal script (.command, .sh, .bash, .zsh) ───────────────────
    const isMacTerminalScript = IS_MAC && (
        lowerPath.endsWith('.command') ||
        lowerPath.endsWith('.sh') ||
        lowerPath.endsWith('.bash') ||
        lowerPath.endsWith('.zsh')
    );

    // Antigravity and Electron apps crash or fail if NODE_OPTIONS with --import is injected into them
    if (isElectronApp || isBrowserApp) {
        delete env.NODE_OPTIONS;
    }

    let finalArgs = [];
    let finalCmd = targetApp;

    if (isNodeApp) {
        if (lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs')) {
            finalCmd = 'node';
            finalArgs = [
                `--import=${PRELOAD_PATH}`,
                targetApp
            ];
        } else {
            finalArgs = [`--import=${PRELOAD_PATH}`];
        }
    } else if (isElectronApp) {
        if (proxyUrl) {
            let forwarderPort = getLocalPort();
            if (!forwarderPort && config.host && config.port) {
                try {
                    forwarderPort = await startLocalForwarder(config);
                } catch (e) {
                    console.error('Failed to start local forwarder:', e);
                }
            }

            const localProxyUrl = forwarderPort ? `http://127.0.0.1:${forwarderPort}` : proxyUrl;

            // Crucial: Antigravity spawns language_server (written in Go) which makes the actual
            // Google API calls. Go does NOT read Chromium's --proxy-server flag! It only reads
            // HTTP_PROXY, HTTPS_PROXY, http_proxy, https_proxy from the environment.
            env.HTTP_PROXY = localProxyUrl;
            env.HTTPS_PROXY = localProxyUrl;
            env.ALL_PROXY = localProxyUrl;
            env.http_proxy = localProxyUrl;
            env.https_proxy = localProxyUrl;
            env.all_proxy = localProxyUrl;
            env.NO_PROXY = '127.0.0.1,localhost';
            env.no_proxy = '127.0.0.1,localhost';

            finalArgs.push(`--proxy-server=${localProxyUrl}`);
            // Ensure local loopback/language_server internal requests stay on 127.0.0.1
            finalArgs.push('--proxy-bypass-list=127.0.0.1;localhost');
        }
    } else if (isBrowserApp) {
        if (proxyUrl) {
            let forwarderPort = getLocalPort();
            if (!forwarderPort && config.host && config.port) {
                try {
                    forwarderPort = await startLocalForwarder(config);
                } catch (e) {
                    console.error('Failed to start local forwarder:', e);
                }
            }

            if (forwarderPort) {
                finalArgs.push(`--proxy-server=http://127.0.0.1:${forwarderPort}`);
            } else {
                try {
                    const p = new URL(proxyUrl);
                    finalArgs.push(`--proxy-server=${p.protocol}//${p.host}`);
                } catch (e) {
                    finalArgs.push(`--proxy-server=${proxyUrl}`);
                }
            }

            // Dedicated isolated profile directory inside wrapper data so it NEVER touches user's personal browser
            const isolatedProfileDir = path.join(__dirname, '.browser-proxy-profile');
            if (!fs.existsSync(isolatedProfileDir)) {
                try { fs.mkdirSync(isolatedProfileDir, { recursive: true }); } catch (e) {}
            }

            finalArgs.push(`--user-data-dir=${isolatedProfileDir}`);
            finalArgs.push('--proxy-bypass-list=<-loopback>');
            // Force browser to run as a separate, distinct instance without background lingering processes
            finalArgs.push('--new-window');
            finalArgs.push('--no-default-browser-check');
            finalArgs.push('--no-first-run');
            finalArgs.push('--disable-background-mode');
            finalArgs.push('--disable-background-networking');
            finalArgs.push('--disable-component-update');
        }
    }

    try {
        const spawnOptions = {
            env: env,
            detached: true
        };

        if (IS_WIN && isConsoleApp) {
            // For console tools like PowerShell or CMD, open them in their own visible terminal window
            spawnOptions.shell = true;
            spawnOptions.stdio = 'ignore';
            finalCmd = `start "" "${targetApp}"`;
            finalArgs = [];
        } else if (IS_WIN && (lowerPath.endsWith('.bat') || lowerPath.endsWith('.cmd'))) {
            // Batch files need a visible terminal window
            spawnOptions.shell = true;
            spawnOptions.stdio = 'ignore';
            spawnOptions.cwd = path.dirname(targetApp);
            finalCmd = `start "" /D "${path.dirname(targetApp)}" "${targetApp}"`;
            finalArgs = [];
        } else if (IS_MAC && isMacTerminalScript) {
            // Shell and .command scripts on macOS — open in a visible Terminal.app window
            // so user sees output and can terminate with Ctrl+C or by closing the window
            try { fs.chmodSync(targetApp, 0o755); } catch (e) {}
            uiLog(`[Launch] 🖥️ Opening in visible macOS Terminal: ${targetApp}`);
            uiLog(`[Launch] HTTP_PROXY=${env.HTTP_PROXY || '(none)'}`);
            uiLog(`[Launch] Forwarder port: ${getLocalPort() || 'not started'}`);

            launchInMacTerminal(JSON.stringify(targetApp), path.dirname(targetApp), env);
            uiLog(`[Launch] ✅ Terminal window opened for: ${path.basename(targetApp)}`);
            return { success: true, pid: 'Terminal', proxyUrl: proxyUrl || 'None (Direct)' };
        } else if (IS_MAC && isNodeApp && (lowerPath.endsWith('.js') || lowerPath.endsWith('.mjs'))) {
            // Standalone Node.js scripts on macOS — run in visible Terminal.app window
            uiLog(`[Launch] 🖥️ Opening Node.js script in visible macOS Terminal: ${targetApp}`);
            const nodeCmd = `node --import=${JSON.stringify(PRELOAD_PATH)} ${JSON.stringify(targetApp)}`;
            launchInMacTerminal(nodeCmd, path.dirname(targetApp), env);
            uiLog(`[Launch] ✅ Terminal window opened for: ${path.basename(targetApp)}`);
            return { success: true, pid: 'Terminal', proxyUrl: proxyUrl || 'None (Direct)' };
        } else if (IS_MAC && lowerPath.endsWith('.py')) {
            // Python scripts on macOS — run in visible Terminal.app window
            uiLog(`[Launch] 🖥️ Opening Python script in visible macOS Terminal: ${targetApp}`);
            const pyCmd = `python3 ${JSON.stringify(targetApp)}`;
            launchInMacTerminal(pyCmd, path.dirname(targetApp), env);
            uiLog(`[Launch] ✅ Terminal window opened for: ${path.basename(targetApp)}`);
            return { success: true, pid: 'Terminal', proxyUrl: proxyUrl || 'None (Direct)' };
        } else if (IS_MAC && isMacAppBundle) {
            // .app bundles on macOS can't be spawned directly — find the real binary
            // inside Contents/MacOS/ and execute it. This correctly passes env vars
            // (HTTP_PROXY, HTTPS_PROXY) and Chromium/Electron --proxy-server flags.
            const binary = getMacBinary(targetApp);
            if (!binary) {
                return { success: false, message: `Could not find executable inside ${targetApp}` };
            }
            spawnOptions.shell = false;
            spawnOptions.stdio = 'ignore';
            spawnOptions.cwd = path.dirname(binary);
            finalCmd = binary;
            // finalArgs already contains proxy flags for Electron/browser apps
        } else {
            // Directly spawn GUI and native executables (Electron, Antigravity, Browsers, etc.)
            // Passing env in spawnOptions guarantees all child processes (and their spawned helpers like Go language_server)
            // inherit HTTP_PROXY, HTTPS_PROXY, and NO_PROXY cleanly.
            spawnOptions.shell = false;
            spawnOptions.stdio = 'ignore';
            spawnOptions.cwd = path.dirname(targetApp);
            finalCmd = targetApp;
        }

        const child = spawn(finalCmd, finalArgs, spawnOptions);

        // ── Diagnostic logs ──────────────────────────────────────────────────
        uiLog(`[Launch] Binary: ${finalCmd}`);
        if (finalArgs.length) uiLog(`[Launch] Args: ${finalArgs.join(' ')}`);
        uiLog(`[Launch] HTTP_PROXY=${env.HTTP_PROXY || '(none)'}`);
        uiLog(`[Launch] HTTPS_PROXY=${env.HTTPS_PROXY || '(none)'}`);
        uiLog(`[Launch] NO_PROXY=${env.NO_PROXY || '(none)'}`);
        uiLog(`[Launch] isElectronApp=${isElectronApp} | isBrowserApp=${isBrowserApp} | isMacBundle=${isMacAppBundle}`);

        child.on('error', (err) => {
            uiLog(`[Launch] ❌ Child process error: ${err.message}`);
        });
        child.unref();

        const pid = child.pid;
        uiLog(`[Launch] ✅ Spawned PID=${pid ?? 'unknown'}`);
        uiLog(`[Launch] Forwarder port: ${getLocalPort() || 'not started'}`);

        return { success: true, pid, proxyUrl: proxyUrl || 'None (Direct)' };
    } catch (e) {
        uiLog(`[Launch] ❌ Exception: ${e.message}`);
        return { success: false, message: e.message };
    }
});

