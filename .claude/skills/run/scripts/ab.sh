#!/usr/bin/env bash
# agent-browser for an isolated instance: pinned version, fresh temporary profile,
# Next dev badge hidden.
#
#   ab.sh --session AB_SESSION <agent-browser command...>
#
# AB_SESSION is printed by `instance.sh start`; `instance.sh stop` closes it.
# The browser is CHROME_PATH or a system Chrome (scripts/isolated-env.mjs findChrome),
# else agent-browser's own Chrome for Testing (`ab.sh install` downloads it once).

set -Eeuo pipefail

VERSION=0.45.1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../../../.." && pwd)"

case " $* " in
*" --session "* | *" install "* | *" --version "* | *" --help "*) ;;
*) echo "error: pass --session AB_SESSION (printed by instance.sh start); the default session is shared" >&2; exit 2 ;;
esac
case " $* " in
*" --profile "* | *" --auto-connect "* | *" --cdp "* | *" --state "* | *" --restore "*)
	echo "error: ab.sh never reuses a browser, profile or saved state; use a fresh session" >&2; exit 2 ;;
esac
unset AGENT_BROWSER_PROFILE AGENT_BROWSER_STATE AGENT_BROWSER_RESTORE AGENT_BROWSER_SESSION_NAME

if [ -z "${AGENT_BROWSER_EXECUTABLE_PATH:-}" ]; then
	# Path via env, not argv: isolated-env.mjs runs its CLI when argv[1] is itself.
	chrome="$(LH_ISOLATED_ENV="$ROOT/scripts/isolated-env.mjs" node --input-type=module -e '
import { pathToFileURL } from "node:url";
const { findChrome } = await import(pathToFileURL(process.env.LH_ISOLATED_ENV).href);
try { console.log(findChrome()); } catch {}
')"
	if [ -n "$chrome" ]; then export AGENT_BROWSER_EXECUTABLE_PATH="$chrome"; fi
fi
# Same as tests/e2e/harness.ts: Linux hosts that restrict user namespaces refuse the sandbox.
export AGENT_BROWSER_ARGS="${AGENT_BROWSER_ARGS:---no-sandbox}"
export AGENT_BROWSER_INIT_SCRIPTS="$HERE/hide-next-badge.js"

exec npx -y "agent-browser@$VERSION" "$@"
