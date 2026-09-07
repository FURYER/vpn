import { EnvHttpProxyAgent, setGlobalDispatcher } from 'undici';

/**
 * This script is injected into Node.js processes via NODE_OPTIONS=--import.
 * It forces all global fetch calls (used by libraries like pi-ai and openai)
 * to route through the proxy defined in the environment variables.
 */

const proxyUrl = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY;

if (proxyUrl) {
    try {
        // EnvHttpProxyAgent automatically reads HTTP_PROXY, HTTPS_PROXY, and NO_PROXY.
        // This ensures that localhost traffic stays local while remote traffic
        // (like Google Gemini) goes through the configured proxy.
        setGlobalDispatcher(new EnvHttpProxyAgent());
        console.log(`[Proxy-Preload] Node.js global dispatcher active. Routing via: ${proxyUrl}`);
    } catch (e) {
        console.error(`[Proxy-Preload] Failed to set global dispatcher: ${e.message}`);
    }
} else {
    console.log('[Proxy-Preload] No proxy environment variables found. Requests remain direct.');
}
