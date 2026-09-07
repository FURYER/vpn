'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const pconfig = require('../proxy-config');

const noProxyDefault = 'localhost,127.0.0.1,::1';

test('buildProxyUrl builds a URL with percent-encoded credentials', () => {
    const url = pconfig.buildProxyUrl({
        scheme: 'http',
        host: 'sg-proxy.example.net',
        port: 1080,
        username: 'u@x',
        password: 'p:w',
    });
    assert.equal(url, 'http://u%40x:p%3Aw@sg-proxy.example.net:1080');
});

test('buildProxyUrl without credentials', () => {
    const url = pconfig.buildProxyUrl({ host: 'h', port: 8080, scheme: 'http' });
    assert.equal(url, 'http://h:8080');
});

test('buildProxyUrl rejects a missing config', () => {
    assert.equal(pconfig.buildProxyUrl(null), null);
});

test('buildEnv sets proxies and a sane NO_PROXY', () => {
    const env = pconfig.buildEnv('http://h:8080', noProxyDefault);
    assert.equal(env.HTTP_PROXY, 'http://h:8080');
    assert.equal(env.HTTPS_PROXY, 'http://h:8080');
    assert.equal(env.ALL_PROXY, 'http://h:8080');
    assert.equal(env.NO_PROXY, noProxyDefault);
});

test('loadConfig normalizes the type field', () => {
    const cfg = pconfig.loadConfig();
    assert.ok(cfg && typeof cfg === 'object');
    assert.ok(cfg.type === 'http' || cfg.type === 'socks');
});

test('resolveProxy matches buildProxyUrl(loadConfig())', () => {
    assert.equal(pconfig.resolveProxy(), pconfig.buildProxyUrl(pconfig.loadConfig()));
});