#!/usr/bin/env bash
# -----------------------------------------------------------------------------------------------
# cloud-setup.sh — prepares a Claude Code CLOUD session (claude.ai/code) to work on Test Pulse.
#
# How it is used: in claude.ai › Code › environment "TestPulse" › Setup script, put:
#     bash scripts/cloud-setup.sh
# The cloud runs it once when it prepares the machine. It is NOT run on laptops automatically.
#
# What it does:
#   1. Installs the dependencies of the backend (root) and of the Custom UI (static/hello-world).
#   2. Installs the Forge CLI and turns off its analytics prompt (it would block a non-interactive shell).
#   3. Checks that the Forge credentials exist as ENVIRONMENT VARIABLES of the cloud environment:
#        FORGE_EMAIL      the Atlassian account that owns the app
#        FORGE_API_TOKEN  an API token created at id.atlassian.com › Security › API tokens
#      They are never written to this repository (it is public on GitHub) and never printed.
#
# It never deploys anything: deploying is still an explicit `forge deploy` step.
# -----------------------------------------------------------------------------------------------
set -u

# Run from the repository root, wherever the cloud starts the script.
cd "$(dirname "$0")/.." || exit 0
log() { echo "[cloud-setup] $*"; }

# 1. Dependencies. `npm ci` uses the lock files, so the cloud builds exactly what the laptop builds.
log "Installing backend dependencies…"
npm ci --no-audit --no-fund || log "WARNING: npm ci (root) failed"
log "Installing Custom UI dependencies…"
(cd static/hello-world && npm ci --no-audit --no-fund) || log "WARNING: npm ci (static/hello-world) failed"

# 2. Forge CLI (global). Analytics off, so no command waits for a yes/no answer.
if ! command -v forge >/dev/null 2>&1; then
  log "Installing the Forge CLI…"
  npm install -g @forge/cli --no-audit --no-fund || log "WARNING: Forge CLI install failed"
fi
command -v forge >/dev/null 2>&1 && forge settings set usage-analytics false >/dev/null 2>&1

# 3. Credentials: only their presence is checked.
if [ -z "${FORGE_EMAIL:-}" ] || [ -z "${FORGE_API_TOKEN:-}" ]; then
  log "WARNING: FORGE_EMAIL / FORGE_API_TOKEN are not set in this cloud environment."
  log "         forge deploy / forge logs will fail until they are added as environment variables."
else
  log "Forge credentials found in the environment."
fi

log "Ready. Typical checks: npm test · forge lint · forge logs -e production --since 15m"
exit 0
