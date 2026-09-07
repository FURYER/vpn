const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { resolveProxy, buildEnv } = require('./proxy-config');

/**
 * CLI launcher: routes the given app through the proxy configured in the GUI
 * (proxy-config.json). Without a configured proxy it launches direct.
 */
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1';
const PRELOAD_PATH = path.resolve(__dirname, 'proxy-preload.mjs');

async function launchApp(appPath, proxyUrl) {
    console.log(`\n🚀 Preparing to launch: ${appPath}`);
    
    if (!fs.existsSync(appPath)) {
        console.error(`❌ Error: File not found at ${appPath}`);
        return;
    }

    // 1. Build the environment (proxy vars only when a proxy is configured)
    const proxyEnv = proxyUrl ? buildEnv(proxyUrl) : { NO_PROXY: DEFAULT_NO_PROXY };
    const env = Object.assign({}, process.env, proxyEnv);

    // 2. Check if it's a Node.js application
    // We look for .js, .mjs, or if the executable is 'node'
    const isNodeApp = appPath.endsWith('.js') || 
                      appPath.endsWith('.mjs') || 
                      appPath.toLowerCase().includes('node.exe');

    let finalArgs = [];
    let finalCmd = appPath;

    if (isNodeApp) {
        console.log('📦 Node.js app detected. Injecting Proxy Preload...');
        
        // If it's a script, we need to run it with node
        if (appPath.endsWith('.js') || appPath.endsWith('.mjs')) {
            finalCmd = 'node';
            finalArgs = [
                `--import=${PRELOAD_PATH}`,
                appPath
            ];
        } else {
            // It's node.exe, we add the import flag to the arguments
            finalArgs = [`--import=${PRELOAD_PATH}`];
        }
    }

    console.log(`⚙️  Environment set. NO_PROXY: ${DEFAULT_NO_PROXY}`);
    console.log(`🛠️  Executing: ${finalCmd} ${finalArgs.join(' ')}`);

    try {
        const child = spawn(finalCmd, finalArgs, { 
            env: env, 
            detached: true, 
            stdio: 'inherit' 
        });

        child.unref();
        console.log(`✅ Process spawned successfully! PID: ${child.pid}`);
    } catch (e) {
        console.error(`❌ Failed to spawn process: ${e.message}`);
    }
}

// --- CLI Entry point ---
const args = process.argv.slice(2);
if (args.length === 0) {
    console.log(`
Usage: node index.js <path-to-app> [proxy-url]
Example: node index.js "C:\\Path\\to\\cursor.exe"
Example: node index.js "C:\\Users\\furye\\Desktop\\deepseek-harness\\start.bat"
    `);
    process.exit(0);
}

const targetApp = args[0];
const proxy = args[1] || resolveProxy();
if (!proxy) {
    console.log('⚠️  No proxy configured — the app will launch WITHOUT proxy routing.');
    console.log('   Configure it in the GUI (Proxy Settings) or pass a URL as the 2nd argument.');
}

launchApp(targetApp, proxy);
