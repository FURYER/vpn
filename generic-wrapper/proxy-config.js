'use strict';
const fs = require('fs');
const path = require('path');

const WRAPPER_ROOT = path.resolve(__dirname, '.');
const CONFIG_FILE = path.join(WRAPPER_ROOT, 'proxy-config.json');

function defaultConfig() {
    return { type: 'http', host: '', port: 0, username: '', password: '' };
}

function normalizeConfig(raw) {
    const c = Object.assign({}, defaultConfig(), raw || {});
    c.type = (String(c.type || 'http').toLowerCase() === 'socks' || String(c.type).toLowerCase() === 'socks5')
        ? 'socks'
        : 'http';
    return c;
}

function loadConfig() {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            return normalizeConfig(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
        }
    } catch (e) { /* fall through */ }
    return defaultConfig();
}

function saveConfig(cfg) {
    const data = JSON.stringify(normalizeConfig(cfg), null, 2);
    fs.writeFileSync(CONFIG_FILE, data, 'utf8');
    return true;
}

// Build a proxy URL like http://user:pass@host:port (or socks5h://...) from fields.
function buildProxyUrl(cfg) {
    const c = normalizeConfig(cfg);
    if (!c.host || !Number(c.port)) return null;
    const scheme = c.type === 'socks' ? 'socks5h' : 'http';
    let url = scheme + '://';
    if (c.username) {
        url += encodeURIComponent(String(c.username));
        if (c.password) url += ':' + encodeURIComponent(String(c.password));
        url += '@';
    }
    url += String(c.host) + ':' + Number(c.port);
    return url;
}

function buildEnv(proxyUrl, noProxy) {
    const env = {};
    if (proxyUrl) {
        env.HTTP_PROXY = proxyUrl;
        env.HTTPS_PROXY = proxyUrl;
        env.ALL_PROXY = proxyUrl;
        // Force Node's global fetch (undici) through the proxy. This covers apps
        // started INDIRECTLY (e.g. a start.bat that runs pnpm/node): any Node
        // process spawned under this environment loads the preload and proxies
        // its fetch calls, while NO_PROXY keeps localhost direct.
        // On Windows --import requires a file:// URL, not a bare C:\ path.
        env.NODE_OPTIONS = '--import=' + require('url').pathToFileURL(
            path.join(__dirname, 'proxy-preload.mjs')
        ).href;
    }
    env.NO_PROXY = noProxy || 'localhost,127.0.0.1,::1';
    return env;
}

function resolveProxy() {
    return buildProxyUrl(loadConfig());
}

module.exports = {
    loadConfig,
    saveConfig,
    buildProxyUrl,
    buildEnv,
    resolveProxy,
    normalizeConfig,
    defaultConfig,
    WRAPPER_ROOT,
};