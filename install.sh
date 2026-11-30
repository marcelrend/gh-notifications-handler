#!/usr/bin/env bash
# Copies the panel and its skills to your personal Copilot folder.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="${COPILOT_HOME:-$HOME/.copilot}"
mkdir -p "$home/extensions/github-inbox" "$home/skills"
cp -R "$here/extension/." "$home/extensions/github-inbox/"
cp -R "$here/skills/." "$home/skills/"
echo "Installed in $home. Start a new session in the Agents window."
