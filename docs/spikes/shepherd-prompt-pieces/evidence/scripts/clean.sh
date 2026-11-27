#!/bin/zsh
# Run a command without this session's Claude Code environment.
for v in ${(k)parameters[(I)CLAUDE*]}; do unset $v; done
unset CODEX_THREAD_ID CODEX_SANDBOX 2>/dev/null
for v in ${(k)parameters[(I)HERDR*]}; do unset $v; done
exec "$@"
