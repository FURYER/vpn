#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/generic-wrapper"

if [ ! -d "node_modules" ]; then
    echo "Installing dependencies..."
    npm install
fi

./node_modules/.bin/electron . "$@"
