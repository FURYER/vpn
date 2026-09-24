'use strict';
const http = require('http');

let localServer = null;
let currentPort = 0;
let currentConfigKey = '';
let logCallback = null;

function setLogCallback(fn) {
    logCallback = fn;
}

function fwdLog(msg) {
    console.log(msg);
    if (logCallback) logCallback(msg);
}

function startLocalForwarder(upstreamConfig) {
    return new Promise((resolve, reject) => {
        const host = upstreamConfig.host;
        const port = Number(upstreamConfig.port);
        const username = upstreamConfig.username || '';
        const password = upstreamConfig.password || '';
        const configKey = `${host}:${port}:${username}:${password}`;

        if (!host || !port) {
            return reject(new Error('Invalid upstream proxy config'));
        }

        // If server is already running with the exact same upstream config, reuse it
        if (localServer && currentPort > 0 && currentConfigKey === configKey) {
            return resolve(currentPort);
        }

        if (localServer) {
            try { localServer.close(); } catch (e) {}
            localServer = null;
            currentPort = 0;
        }

        const authHeader = (username && password)
            ? 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
            : null;

        const server = http.createServer((clientReq, clientRes) => {
            fwdLog(`[Forwarder] HTTP ${clientReq.method} ${clientReq.url}`);

            const options = {
                hostname: host,
                port: port,
                method: clientReq.method,
                path: clientReq.url,
                headers: Object.assign({}, clientReq.headers)
            };

            if (authHeader) {
                options.headers['Proxy-Authorization'] = authHeader;
            }

            const upstreamReq = http.request(options, (upstreamRes) => {
                fwdLog(`[Forwarder] HTTP response ${upstreamRes.statusCode} for ${clientReq.url}`);
                clientRes.writeHead(upstreamRes.statusCode, upstreamRes.headers);
                upstreamRes.pipe(clientRes);
            });

            upstreamReq.on('error', (err) => {
                fwdLog(`[Forwarder] HTTP error for ${clientReq.url}: ${err.message}`);
                try {
                    clientRes.writeHead(502, { 'Content-Type': 'text/plain' });
                    clientRes.end(`Local Forwarder Error: ${err.message}`);
                } catch (e) {}
            });

            clientReq.pipe(upstreamReq);
        });

        server.on('connect', (req, clientSocket, head) => {
            fwdLog(`[Forwarder] CONNECT tunnel: ${req.url}`);
            clientSocket.on('error', () => {});

            const upstreamReq = http.request({
                hostname: host,
                port: port,
                method: 'CONNECT',
                path: req.url,
                headers: authHeader ? { 'Proxy-Authorization': authHeader } : {}
            });

            upstreamReq.setTimeout(15000, () => {
                upstreamReq.destroy(new Error('Upstream proxy connection timed out'));
            });

            upstreamReq.on('connect', (res, upstreamSocket, upstreamHead) => {
                if (res.statusCode !== 200) {
                    fwdLog(`[Forwarder] CONNECT rejected ${res.statusCode} for ${req.url}`);
                    try {
                        clientSocket.write(`HTTP/1.1 ${res.statusCode} ${res.statusMessage}\r\n\r\n`);
                    } catch (e) {}
                    clientSocket.end();
                    return;
                }

                fwdLog(`[Forwarder] CONNECT established: ${req.url}`);

                try {
                    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                    if (upstreamHead && upstreamHead.length > 0) {
                        clientSocket.write(upstreamHead);
                    }
                    if (head && head.length > 0) {
                        upstreamSocket.write(head);
                    }
                } catch (e) {
                    clientSocket.destroy();
                    upstreamSocket.destroy();
                    return;
                }

                upstreamSocket.pipe(clientSocket);
                clientSocket.pipe(upstreamSocket);

                upstreamSocket.on('error', () => clientSocket.destroy());
                clientSocket.on('error', () => upstreamSocket.destroy());
                upstreamSocket.on('close', () => clientSocket.destroy());
                clientSocket.on('close', () => upstreamSocket.destroy());
            });

            upstreamReq.on('error', (err) => {
                fwdLog(`[Forwarder] CONNECT error for ${req.url}: ${err.message}`);
                try {
                    clientSocket.write(`HTTP/1.1 502 Bad Gateway\r\n\r\nProxy Error: ${err.message}`);
                } catch (e) {}
                clientSocket.destroy();
            });

            upstreamReq.end();
        });

        const PREFERRED_PORT = 12334;

        function tryListen(targetPort) {
            server.listen(targetPort, '127.0.0.1', () => {
                currentPort = server.address().port;
                currentConfigKey = configKey;
                localServer = server;
                fwdLog(`[Forwarder] Listening on 127.0.0.1:${currentPort} -> Upstream: ${host}:${port}`);
                resolve(currentPort);
            });
        }

        server.once('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                fwdLog(`[Forwarder] Port ${PREFERRED_PORT} in use, using dynamic port...`);
                tryListen(0);
            } else {
                reject(err);
            }
        });

        tryListen(PREFERRED_PORT);
    });
}

function getLocalPort() {
    return currentPort;
}

function stopLocalForwarder() {
    if (localServer) {
        try { localServer.close(); } catch (e) {}
        localServer = null;
        currentPort = 0;
        currentConfigKey = '';
    }
}

module.exports = {
    startLocalForwarder,
    getLocalPort,
    stopLocalForwarder,
    setLogCallback
};
