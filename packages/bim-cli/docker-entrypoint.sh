#!/bin/sh
# Headless MutinyBIM container entrypoint.
# Accepts both `docker run ... <command> [args]` and `docker run ... mutiny <command> [args]`.
# Also supports `mutinybim-mcp` and `mutinybim-script` when named directly as the first argument.
set -eu

if [ "$#" -eq 0 ]; then
  exec /usr/local/bin/mutiny help
fi

case "$1" in
  mutiny)
    shift
    exec /usr/local/bin/mutiny "$@"
    ;;
  mutinybim-mcp)
    shift
    exec /usr/local/bin/mutinybim-mcp "$@"
    ;;
  mutinybim-script)
    shift
    exec /usr/local/bin/mutinybim-script "$@"
    ;;
  *)
    exec /usr/local/bin/mutiny "$@"
    ;;
esac
