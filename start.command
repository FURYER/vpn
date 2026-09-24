#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/generic-wrapper"

# Install Homebrew if missing
if ! command -v brew &>/dev/null; then
    echo "Installing Homebrew..."
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
    # Add brew to PATH for Apple Silicon Macs
    eval "$(/opt/homebrew/bin/brew shellenv)" 2>/dev/null || eval "$(/usr/local/bin/brew shellenv)" 2>/dev/null
fi

# Install Node.js if missing
if ! command -v npm &>/dev/null; then
    echo "Installing Node.js..."
    brew install node
fi

# Install npm dependencies if missing
if [ ! -d "node_modules" ]; then
    echo "Installing dependencies..."
    npm install
fi

# Remove macOS quarantine from Electron (fixes sandbox_extension_issue_file error)
if [ -d "node_modules/electron/dist/Electron.app" ]; then
    xattr -rd com.apple.quarantine node_modules/electron/dist/Electron.app 2>/dev/null
fi

./node_modules/.bin/electron . "$@"
