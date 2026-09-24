#!/bin/bash
# Mac/Linux launch script for Generic Proxy Wrapper
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/generic-wrapper"
./node_modules/.bin/electron . "$@"
