#!/usr/bin/env bash
# agent-browser for an isolated instance: pinned version, fresh temporary profile,
# localhost only, Next dev badge hidden.
#
#   ab.sh --session AB_SESSION <command> [args...]
#   ab.sh install | --version | --help
#
# AB_SESSION is printed by `instance.sh start`; `instance.sh stop` closes it.
# The browser is CHROME_PATH or a system Chrome (scripts/isolated-env.mjs findChrome),
# else agent-browser's own Chrome for Testing (`ab.sh install` downloads it once).
#
# Isolation: agent-browser.json (replaces ~/.agent-browser/config.json) allows only
# localhost, which also makes agent-browser refuse profiles, auto-connect, CDP and
# restore/state replay. Inherited AGENT_BROWSER_* variables are dropped, and flags
# or commands that pick another browser, profile, provider or session are refused.

set -Eeuo pipefail

VERSION=0.45.1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"

refuse() { echo "error: $1" >&2; exit 2; }

if [ $# -eq 1 ] && { [ "$1" = install ] || [ "$1" = --version ] || [ "$1" = --help ]; }; then
	:
else
	[ "${1:-}" = --session ] && [ -n "${2:-}" ] && [ -n "${3:-}" ] ||
		refuse "usage: ab.sh --session AB_SESSION <command> [args...] (AB_SESSION is printed by instance.sh start)"
	case "$3" in
	connect | auth | state | profiles) refuse "ab.sh never attaches to another browser or loads saved state ($3)" ;;
	esac
	for arg in "${@:3}"; do
		case "$arg" in
		--session | --session=* | --session-name | --session-name=* | --namespace | --namespace=* | \
			--profile | --profile=* | --auto-connect | --auto-connect=* | --cdp | --cdp=* | \
			--state | --state=* | --restore | --restore=* | -p | --provider | --provider=* | \
			--config | --config=* | --allowed-domains | --allowed-domains=* | --extension | --extension=* | \
			--executable-path | --executable-path=* | --engine | --engine=* | --all)
			refuse "ab.sh refuses $arg: every session is a fresh local browser, closed on its own" ;;
		esac
	done
fi

while IFS= read -r name; do unset "$name"; done < <(compgen -e | grep '^AGENT_BROWSER_' || true)

# Path via env, not argv: isolated-env.mjs runs its CLI when argv[1] is itself.
chrome="$(LH_ISOLATED_ENV="$ROOT/scripts/isolated-env.mjs" node --input-type=module -e '
import { pathToFileURL } from "node:url";
const { findChrome } = await import(pathToFileURL(process.env.LH_ISOLATED_ENV).href);
try { console.log(findChrome()); } catch {}
')"
if [ -n "$chrome" ]; then export AGENT_BROWSER_EXECUTABLE_PATH="$chrome"; fi
export AGENT_BROWSER_CONFIG="$HERE/agent-browser.json"
# Same as tests/e2e/harness.ts: Linux hosts that restrict user namespaces refuse the sandbox.
export AGENT_BROWSER_ARGS="--no-sandbox"
export AGENT_BROWSER_INIT_SCRIPTS="$HERE/hide-next-badge.js"
# A session nobody closes shuts itself down.
export AGENT_BROWSER_IDLE_TIMEOUT_MS=1800000

exec npx -y "agent-browser@$VERSION" "$@"
