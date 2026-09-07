'use strict';
const net = require('net');
const { spawn } = require('child_process');
const { ProxyAgent } = require('undici');

/**
 * Proxy connectivity checks, shared by the GUI and the live indicator.
 * A proxy is "connected" only when BOTH hold:
 *   1. Something is listening on the proxy host:port, and
 *   2. A real outbound request *through* the proxy succeeds and returns a public IP.
 *
 * Supports HTTP(S) proxies (via undici ProxyAgent) and SOCKS (via curl --socks5-hostname).
 */

function parseProxyUrl(proxyUrl) {
    if (!proxyUrl) throw new Error('Proxy URL is empty');
    let u;
    try {
        u = new URL(proxyUrl);
    } catch (e) {
        throw new Error('Invalid proxy URL: ' + proxyUrl);
    }
    const host = u.hostname || '127.0.0.1';
    const port = u.port ? Number(u.port) : 0;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error('Invalid proxy port in URL: ' + proxyUrl);
    }
    const protocol = String(u.protocol || 'http:').toLowerCase();
    const isSocks = protocol.indexOf('socks') === 0;
    let username = '';
    let password = '';
    if (u.username) {
        try { username = decodeURIComponent(u.username); } catch (e) { username = u.username; }
    }
    if (u.password) {
        try { password = decodeURIComponent(u.password); } catch (e) { password = u.password; }
    }
    return { host, port, isSocks, username, password };
}

function checkPort(host, port, timeoutMs = 1500) {
    return new Promise((resolve) => {
        const socket = new net.Socket();
        let settled = false;
        const done = (ok) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(ok);
        };
        socket.setTimeout(timeoutMs);
        socket.once('connect', () => done(true));
        socket.once('timeout', () => done(false));
        socket.once('error', () => done(false));
        socket.connect(port, host);
    });
}

function parseIpJson(text) {
    try {
        const data = JSON.parse(text);
        if (data && data.ip) return String(data.ip);
    } catch (e) { /* fall through */ }
    return 'unknown';
}
// Egress check through a SOCKS proxy using curl (Windows ships curl.exe).
function checkSocks(parsed, targetUrl, timeoutMs) {
    const secs = Math.max(3, Math.ceil(timeoutMs / 1000));
    const args = [
        '-sS', '--show-error',
        '--max-time', String(secs),
        '--socks5-hostname', parsed.host + ':' + parsed.port,
    ];
    if (parsed.username) args.push('--proxy-user', parsed.username + ':' + parsed.password);
    args.push(targetUrl);
    return new Promise((resolve) => {
        let out = '';
        let err = '';
        let child;
        try {
            child = spawn('curl.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
            resolve({ ok: false, ip: null, message: 'curl not available: ' + e.message });
            return;
        }
        const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* ignore */ } }, timeoutMs + 500);
        child.stdout.on('data', (d) => { out += d.toString(); });
        child.stderr.on('data', (d) => { err += d.toString(); });
        child.on('error', (e) => {
            clearTimeout(timer);
            resolve({ ok: false, ip: null, message: 'curl error: ' + e.message });
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                resolve({ ok: false, ip: null, message: 'SOCKS egress failed (' + code + '): ' + err.trim() });
            } else {
                resolve({ ok: true, ip: parseIpJson(out.trim()), message: '' });
            }
        });
    });
}
/**
 * Full check. Returns { state, reachable, ip?, message } where state is one of:
 *   'connected'    - port open AND outbound through the proxy succeeded
 *   'disconnected' - nothing listening on the proxy host:port
 *   'error'        - port open but the request through the proxy failed
 *
 * `targetUrl`, `fetchImpl`, and `agentFactory` are overridable only to unit-test
 * the HTTP path without a real proxy.
 */
async function checkConnection(proxyUrl, opts) {
    const o = opts || {};
    const targetUrl = o.targetUrl || 'https://api.ipify.org?format=json';
    const timeoutMs = o.timeoutMs || 8000;
    const parsed = parseProxyUrl(proxyUrl);

    const reachable = await checkPort(parsed.host, parsed.port);
    if (!reachable) {
        return { state: 'disconnected', reachable: false, message: 'Proxy is not reachable' };
    }

    if (parsed.isSocks) {
        const r = await checkSocks(parsed, targetUrl, timeoutMs);
        if (r.ok) {
            return { state: 'connected', reachable: true, ip: r.ip, message: 'Connected' };
        }
        return { state: 'error', reachable: true, message: r.message || 'SOCKS egress failed' };
    }

    // HTTP(S) proxy path.
    let agent = null;
    if (o.agentFactory) {
        agent = o.agentFactory(proxyUrl);
    } else if (!o.fetchImpl) {
        try {
            agent = new ProxyAgent(proxyUrl);
        } catch (e) {
            return { state: 'error', reachable: true, message: 'Bad proxy: ' + e.message };
        }
    }

    const doFetch = o.fetchImpl || fetch;
    const init = { signal: AbortSignal.timeout(timeoutMs) };
    if (agent) init.dispatcher = agent;

    try {
        const response = await doFetch(targetUrl, init);
        if (!response.ok) {
            return { state: 'error', reachable: true, message: 'Proxy up but request failed (HTTP ' + response.status + ')' };
        }
        let ip = 'unknown';
        try {
            const data = await response.json();
            if (data && data.ip) ip = String(data.ip);
        } catch (e) {
            ip = parseIpJson(await response.text());
        }
        return { state: 'connected', reachable: true, ip, message: 'Connected' };
    } catch (e) {
        return { state: 'error', reachable: true, message: 'Proxy up but request failed: ' + ((e && e.message) || e) };
    }
}

module.exports = { checkConnection, checkPort, parseProxyUrl, checkSocks };