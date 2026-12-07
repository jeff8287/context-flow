#!/bin/sh
# Runs one of this plugin's scripts on a node it can find. Herdr's server, and the shell the tab bar runs its commands
# in, may not have the PATH of an interactive shell: the node Context Flow's server runs on is written down in
# ~/.context-flow/node, as the Context Flow hook (plugin/context-flow/hooks/along.sh) uses it.
here="$(cd "$(dirname "$0")" && pwd)"
script="$1"
shift
kept="$(cat "${CONTEXT_FLOW_HOME:-$HOME/.context-flow}/node" 2>/dev/null)"
for node in "$CONTEXT_FLOW_NODE" "$kept" node /opt/homebrew/bin/node /usr/local/bin/node; do
  [ -n "$node" ] && command -v "$node" >/dev/null 2>&1 && exec "$node" "$here/$script" "$@"
done
echo "Context Flow: node를 찾지 못했습니다 (PATH=$PATH)" >&2
exit 1
