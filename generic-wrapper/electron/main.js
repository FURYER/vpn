const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const os = require('os');
const { checkConnection } = require('./proxy-check');
const { buildEnv, resolveProxy } = require('../proxy-config');

// Smoke-test mode: run the app headlessly-ish, verify the renderer ran cleanly,
// then exit 0/1. Enabled with the environment variable GW_SMOKE_TEST=1.
const SMOKE = process.env.GW_SMOKE_TEST === '1';

// --- Configuration ---
const DEFAULT_PROXY = 'http://127.0.0.1:12334';
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1';
const PRELOAD_MJS_URL = require('url').pathToFileURL(
    path.resolve(__dirname, '..', 'proxy-preload.mjs')
).href;

let mainWindow;

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 900,
        height: 600,
        frame: false, // Minimalist look
        backgroundColor: '#0f1220',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
        },
        icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    });

    mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    mainWindow.on('closed', () => { mainWindow = null; });
}

// --- Window Control Handlers ---
ipcMain.on('win-min', () => {
    if (mainWindow) mainWindow.minimize();
});

ipcMain.on('win-close', () => {
    app.quit();
});

// --- Proxy Connection Tester (runs on app open and on app launch, never on a timer) ---
ipcMain.handle('check-proxy', async (event, { proxyUrl }) => {
    return checkConnection(proxyUrl);
});

// --- Proxy Settings (fields are managed in the UI; this file is just persistence) ---
ipcMain.handle('get-proxy-settings', () => {
    const { loadConfig } = require('../proxy-config');
    return loadConfig();
});

ipcMain.handle('save-proxy-settings', (event, cfg) => {
    const { saveConfig } = require('../proxy-config');
    return saveConfig(cfg || {});
});

// --- Proxy Launcher Logic ---
// The proxy URL is resolved from the saved settings; if none is configured the
// app simply launches without proxy environment variables.
ipcMain.handle('launch-app', async (event, { appPath } = {}) => {
    console.log(`\n🚀 Launching: ${appPath}`);

    if (!appPath || !fs.existsSync(appPath)) {
        throw new Error(`File not found: ${appPath}`);
    }

    const proxyUrl = resolveProxy();

    // Environment variables for "proxy-aware" apps (curl, git, etc.)
    const proxyEnv = proxyUrl ? buildEnv(proxyUrl) : { NO_PROXY: 'localhost,127.0.0.1,::1' };
    const env = Object.assign({}, process.env, proxyEnv);
    console.log(proxyUrl ? `🔁 Proxy: ${proxyUrl}` : '⚠️  No proxy configured — launching direct.');

    // 2. Detect if it's a Node.js application to apply the undici preload
    const isNodeApp = appPath.endsWith('.js') || 
                      appPath.endsWith('.mjs') || 
                      appPath.toLowerCase().includes('node.exe');

    // 3. Detect Chromium-family apps: they IGNORE proxy env vars and need
    //    command-line flags (--proxy-server) instead. This covers both browsers
    //    and Electron-based IDEs (VS Code forks like Antigravity).
    const baseName = path.basename(appPath).toLowerCase();
    const isFirefox = baseName.includes('firefox');
    const isBrowser = !isFirefox && (
        baseName.includes('browser.exe') ||  // Yandex: browser.exe
        baseName.includes('chrome') ||
        baseName.includes('msedge') ||
        baseName.includes('edge') ||
        baseName.includes('opera') ||
        baseName.includes('brave') ||
        baseName.includes('vivaldi') ||
        baseName.includes('chromium')
    );
    const isElectronIde = baseName.includes('antigravity') ||
                          baseName.includes('code') ||   // VS Code, Cursor, etc.
                          baseName.includes('windsurf');
    const isChromiumApp = isBrowser || isElectronIde;

    let finalCmd = appPath;
    let finalArgs = [];

    if (proxyUrl && isChromiumApp) {
        // Strip scheme/userinfo for the flag: Chromium wants host:port.
        const parsed = new URL(proxyUrl);
        const proxyHostPort = parsed.host; // includes port
        console.log('🌐 Chromium app detected. Injecting --proxy-server flag...');
        finalArgs = [
            `--proxy-server=http://${proxyHostPort}`,
            '--proxy-bypass-list=<-loopback>',
        ];
        if (isBrowser) {
            // Dedicated profile guarantees the flags apply even if another
            // instance of the browser is already running with default profile.
            // (Deliberately NOT set for IDEs: it would reset their settings.)
            finalArgs.push(`--user-data-dir=${path.join(os.tmpdir(), 'gw-proxy-profile')}`);
        }
        // Chromium apps cannot take proxy credentials from the CLI: the app will
        // show its own login/password dialog on first request.
    }

    if (isNodeApp) {
        console.log('📦 Node.js app detected. Injecting Proxy Preload...');
        if (appPath.endsWith('.js') || appPath.endsWith('.mjs')) {
            finalCmd = 'node';
            finalArgs = [`--import=${PRELOAD_MJS_URL}`, appPath];
        } else {
            // It's node.exe, add the import flag to args
            finalArgs = [`--import=${PRELOAD_MJS_URL}`];
        }
    }

    try {
        // Launch through the shell with a fully quoted command line. Spawning the
        // exe directly fails with EACCES for some installs (e.g. Antigravity).
        let commandLine = /\s/.test(finalCmd) ? `"${finalCmd}"` : finalCmd;
        if (finalArgs.length) {
            // Quote args containing spaces OR cmd.exe metacharacters (e.g. the
            // "<-loopback>" in --proxy-bypass-list, which cmd would otherwise
            // treat as file redirection and break the launch).
            commandLine += ' ' + finalArgs.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a}"` : a)).join(' ');
        }
        const child = spawn(commandLine, {
            cwd: path.dirname(appPath),
            env: env,
            detached: true,
            stdio: 'ignore',
            shell: process.platform === 'win32',
            windowsHide: true,
        });

        child.unref();
        return {
            success: true,
            pid: child.pid,
            // Chromium apps cannot take proxy credentials from the CLI:
            // the app will show its own login/password dialog once.
            needsProxyAuth: !!(proxyUrl && isChromiumApp),
        };
    } catch (e) {
        console.error(`Spawn error: ${e.message}`);
        throw e;
    }
});

app.whenReady().then(() => {
    createWindow();

    // Smoke-test hook: verify the renderer ran to completion, then exit.
    if (SMOKE && mainWindow) {
        mainWindow.webContents.once('did-fail-load', (e, code, desc) => {
            console.error('[SMOKE] did-fail-load code=' + code + ' desc=' + desc);
            app.exit(1);
        });
        mainWindow.webContents.once('did-finish-load', async () => {
            try {
                const result = await mainWindow.webContents.executeJavaScript(
                    '(() => {' +
                    '  const hasApi = typeof window.api !== "undefined" && typeof window.api.checkProxy === "function";' +
                    '  const ran = window.__GW_RENDERED === true;' +
                    '  const appList = !!document.getElementById("app-list");' +
                    '  const host = !!document.getElementById("proxy-host");' +
                    '  const port = !!document.getElementById("proxy-port");' +
                    '  const dot = document.getElementById("conn-dot");' +
                    '  return { hasApi, ran, appList, host, port,' +
                    '    dotClass: dot ? dot.className : null,' +
                    '    bodyChildren: document.body ? document.body.children.length : 0 };' +
                    '})()'
                );
                console.log('[SMOKE] result=' + JSON.stringify(result));
                const ok = result && result.hasApi && result.ran && result.appList &&
                    result.host && result.port && result.dotClass && result.bodyChildren > 0;
                try {
                    fs.writeFileSync(path.join(__dirname, '..', 'smoke-test-result.json'), JSON.stringify({ ok, result }));
                } catch (_) { /* non-fatal */ }
                app.exit(ok ? 0 : 1);
            } catch (err) {
                console.error('[SMOKE] executeJavaScript failed: ' + err.message);
                app.exit(1);
            }
        });
    }

    app.on('activate', () => {
        if (mainWindow === null) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});
