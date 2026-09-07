'use strict';
// --- Persistent app list ---
let apps = JSON.parse(localStorage.getItem('proxied-apps') || '[]');

// --- DOM refs ---
const pathInput = document.getElementById('app-path');
const addBtn = document.getElementById('add-app');
const appList = document.getElementById('app-list');

const proxyType = document.getElementById('proxy-type');
const proxyHost = document.getElementById('proxy-host');
const proxyPort = document.getElementById('proxy-port');
const proxyLogin = document.getElementById('proxy-login');
const proxyPassword = document.getElementById('proxy-password');
const saveBtn = document.getElementById('save-proxy');

const connDot = document.getElementById('conn-dot');
const statusText = document.getElementById('status-text');
const routeText = document.getElementById('route-text');

// --- Proxy URL helpers ---
function currentProxyUrl() {
    const type = proxyType.value;
    const host = proxyHost.value.trim();
    const port = Number(proxyPort.value.trim());
    if (!host || !port) return null;
    const scheme = type === 'socks' ? 'socks5h' : 'http';
    let url = scheme + '://';
    if (proxyLogin.value) {
        url += encodeURIComponent(proxyLogin.value);
        if (proxyPassword.value) url += ':' + encodeURIComponent(proxyPassword.value);
        url += '@';
    }
    url += host + ':' + port;
    return url;
}

// --- Proxy status indicator ---
function setStatus(state, message) {
    // state: idle | checking | connected | disconnected | error
    connDot.className = 'conn-badge conn-dot status-' + state;
    const labelEl = document.getElementById('conn-label');
    if (labelEl) {
        if (state === 'idle') labelEl.innerText = 'Idle';
        else if (state === 'checking') labelEl.innerText = 'Checking...';
        else if (state === 'connected') labelEl.innerText = message || 'Connected';
        else if (state === 'disconnected') labelEl.innerText = 'Disconnected';
        else if (state === 'error') labelEl.innerText = message || 'Error';
    }
}

// Returns the check result ({state,...}) or null. Pings the proxy once.
async function performCheck() {
    const proxyUrl = currentProxyUrl();
    if (!proxyUrl) {
        setStatus('idle');
        return null;
    }
    setStatus('checking');
    try {
        const result = await window.api.checkProxy(proxyUrl);
        const s = result && result.state;
        const ip = result && result.ip;
        const msg = s === 'connected' ? (ip ? `Connected (${ip})` : 'Connected') : (result && result.message) || (s === 'disconnected' ? 'Disconnected' : 'Error');
        setStatus(s === 'connected' ? 'connected' : s === 'disconnected' ? 'disconnected' : 'error', msg);
        return result;
    } catch (e) {
        setStatus('error', 'Error');
        return null;
    }
}

// --- Settings ---
function loadSettings() {
    window.api.getProxySettings().then(function (cfg) {
        if (cfg) {
            proxyType.value = cfg.type === 'socks' ? 'socks' : 'http';
            proxyHost.value = cfg.host || '';
            proxyPort.value = String(cfg.port || '');
            proxyLogin.value = cfg.username || '';
            proxyPassword.value = cfg.password || '';
            routeText.innerText = currentProxyUrl() || '—';
        }
        performCheck(); // check once on open
    }).catch(function () {
        performCheck();
    });
}

saveBtn.addEventListener('click', function () {
    window.api.saveProxySettings(currentSettings()).then(function (ok) {
        statusText.innerText = ok ? 'Settings saved' : 'Save failed';
        routeText.innerText = currentProxyUrl() || '—';
        performCheck();
    }).catch(function (e) {
        statusText.innerText = 'Save failed';
        alert('Could not save settings: ' + (e && e.message));
    });
});

// --- App list management ---
function loadApps() {
    try { return JSON.parse(localStorage.getItem('proxied-apps') || '[]'); }
    catch (e) { return []; }
}

function saveApps(list) {
    localStorage.setItem('proxied-apps', JSON.stringify(list));
}

function renderApps() {
    apps = loadApps();
    appList.innerHTML = '';
    if (!apps.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.innerText = 'No apps added yet. Add a path above to get started.';
        appList.appendChild(empty);
        return;
    }
    apps.forEach(function (appPath, index) {
        const row = document.createElement('div');
        row.className = 'app-row';

        const name = document.createElement('span');
        name.className = 'app-name';
        name.title = appPath;
        name.innerText = appPath.split('\\').pop() || appPath;

        const launch = document.createElement('button');
        launch.className = 'btn-launch';
        launch.innerText = 'Launch';
        launch.addEventListener('click', function () { launchApp(appPath); });

        const remove = document.createElement('button');
        remove.className = 'btn-remove';
        remove.innerText = '✕';
        remove.title = 'Remove';
        remove.addEventListener('click', function () {
            const list = loadApps();
            list.splice(index, 1);
            saveApps(list);
            renderApps();
        });

        row.appendChild(name);
        row.appendChild(launch);
        row.appendChild(remove);
        appList.appendChild(row);
    });
}

addBtn.addEventListener('click', function () {
    const p = pathInput.value.trim();
    if (!p) return;
    const list = loadApps();
    if (list.indexOf(p) === -1) list.push(p);
    saveApps(list);
    pathInput.value = '';
    renderApps();
});

// --- Launching an app through the proxy ---
async function launchApp(appPath) {
    statusText.innerText = 'Checking proxy…';
    const result = await performCheck();
    if (result && result.state !== 'connected') {
        const ok = confirm(
            'Proxy is not connected (' + result.state + ').\n' +
            'Launch the app anyway WITHOUT proxy routing?'
        );
        if (!ok) { statusText.innerText = 'Launch cancelled'; return; }
    } else {
        statusText.innerText = 'Proxy OK — launching…';
    }
    try {
        await window.api.saveProxySettings(currentSettings());
        const result = await window.api.launchApp(appPath);
        if (result && result.needsProxyAuth) {
            alert(
                'The browser was launched with the proxy flag.\n' +
                'The browser will ask for proxy login/password on the first page load:\n' +
                'enter your proxy credentials there (user: ' + (proxyLogin.value || '—') + ').'
            );
        }
        statusText.innerText = 'Launched: ' + (appPath.split('\\').pop() || appPath);
    } catch (e) {
        statusText.innerText = 'Launch failed';
        alert('Could not launch app: ' + (e && e.message));
    }
}

function currentSettings() {
    return {
        type: proxyType.value,
        host: proxyHost.value.trim(),
        port: Number(proxyPort.value.trim()) || 0,
        username: proxyLogin.value,
        password: proxyPassword.value,
    };
}

// --- Window controls ---
document.getElementById('win-min').addEventListener('click', function () { window.api.minimize(); });
document.getElementById('win-close').addEventListener('click', function () { window.api.close(); });

// --- Boot ---
loadSettings();
renderApps();
window.__GW_RENDERED = true;
