const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');

const { checkConnection, checkPort, parseProxyUrl } = require('../electron/proxy-check');

async function getFreePort() {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    return port;
}

test('parseProxyUrl parses host and port', () => {
    assert.deepEqual(parseProxyUrl('http://127.0.0.1:12334'), {
        host: '127.0.0.1', port: 12334, isSocks: false, username: '', password: '',
    });
    assert.equal(parseProxyUrl('http://localhost:8080').host, 'localhost');
    assert.equal(parseProxyUrl('socks5://u:p@h:1080').isSocks, true);
    assert.equal(parseProxyUrl('socks5://u%40x:p%3Aw@h:1080').username, 'u@x');
    assert.throws(() => parseProxyUrl('not-a-url'));
});

test('checkPort returns true for an open TCP listener', async () => {
    const server = net.createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
        assert.equal(await checkPort('127.0.0.1', port), true);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('checkPort returns false for a closed port', async () => {
    const port = await getFreePort();
    assert.equal(await checkPort('127.0.0.1', port), false);
});

test('checkConnection reports disconnected when nothing listens on the proxy port', async () => {
    const port = await getFreePort();
    const result = await checkConnection(`http://127.0.0.1:${port}`);
    assert.equal(result.state, 'disconnected');
    assert.equal(result.reachable, false);
});

test('checkConnection reports connected when the proxied check succeeds (mock fetch for the ipify round-trip)', async () => {
    // A plain TCP listener satisfies the "port reachable" gate. The actual ipify
    // round-trip is exercised through a mock fetch (injected), so the test never
    // requires a real CONNECT-capable proxy or internet access.

    const listener = net.createServer();
    await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const { port } = listener.address();
    try {
        const mockFetch = async (url, init) => ({
            ok: true,
            json: async () => ({ ip: '203.0.113.7' }),
            text: async () => '{ "ip": "203.0.113.7" }',
        });
        const result = await checkConnection(`http://127.0.0.1:${port}`, { fetchImpl: mockFetch });
        assert.equal(result.state, 'connected');
        assert.equal(result.reachable, true);
        assert.equal(result.ip, '203.0.113.7');
    } finally {
        await new Promise((resolve) => listener.close(resolve));
    }
});