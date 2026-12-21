# Spike: Antigravity CLI (`agy`) Backend Transport

Date: 2026-12-21.

Question: how can Troupe launch Google Antigravity CLI (`agy`) as a first-class `antigravity` backend while preserving Troupe's guarantees (ephemeral per-run isolation, clean `--show-prompt` preview, secret protection, streaming JSON decoding, and fail-closed validation)?

## Environment tested

| Component | Version |
| --- | --- |
| Antigravity CLI (`agy`) | `1.6.1` |
| Bun | `1.2.22` |
| Host | macOS, arm64 |

## Summary of findings

`agy` 1.6.1 does not expose `--system-prompt`, `--append-system-prompt`, or `--mcp-config` CLI flags, and `settings.json` / `--settings` does not accept system prompt or MCP server keys. However, `--add-dir <dir>` discovers `.agents/` customizations inside an arbitrary ephemeral directory without modifying user or workspace files:

1. **System prompt (`promptMode: append`)**: Putting `.agents/agents/<name>.md` (`mainAgent: true`, `subagent: false`) inside an owner-only (`0700`) temporary directory and launching `agy --add-dir <dir> --agent <name>` appends the Markdown body to Antigravity's system instructions, preserves all default tools (`read_file`, etc.), preserves the workspace's own `AGENTS.md`, and works in both embedded (`--no-server`) and default shared-server modes.
2. **System prompt (`promptMode: replace`)**: **Not supported in `agy` 1.6.1.** Passing `--agent /path/to/file.md` directly fails (`unknown agent ...`). Setting `excludeDefaultComponents: true` in custom agent frontmatter delivers the custom prompt, but strips almost all default tools (leaving only `manage_task`); pairing it with `tools: ["*"]` fails to start (`timeout waiting for cascade to start running`). Troupe therefore rejects `promptMode: replace` on `antigravity` at compile time and in the adapter, directing declarations to `promptMode: { antigravity: append }`.
3. **MCP servers (stdio and Streamable HTTP)**: Putting `.agents/mcp_config.json` inside the same `--add-dir <dir>` loads both stdio and Streamable HTTP MCP servers, with or without `--agent`:
   - **Stdio `cwd` is honored**: verified with a stdio MCP probe server recording `process.cwd()` equal to a distinct configured `cwd`.
   - **No `${VAR}` expansion**: `agy` 1.6.1 passes `${...}` strings literally in stdio `args`, stdio `env`, and HTTP `headers` (captured via a local HTTP server). Literal `${` in plain fields therefore does not require Claude's D-033 guard.
   - **Interpolated HTTP header secrets**: because `agy` 1.6.1 does not expand `${VAR}` in HTTP headers, Troupe cannot pass HTTP secrets by environment reference. Instead, the resolved header value is written only into the owner-only (`0600`) temporary `.agents/mcp_config.json` inside the `0700` overlay directory. `RunScope` removes the overlay directory on normal exit, errors, and handled termination signals (`SIGHUP`, `SIGINT`, `SIGQUIT`, `SIGTERM`); `SIGKILL`, any other unhandled fatal signal, or a crash leaves the file behind. Secrets never appear in `argv`, `displayArgv`, or `--show-prompt` previews.
   - **Decision record**: See the 2026-12-21 amendment to D-029 in `missions/plans/agent-format/plan.md` for the approved exception and its known limits.
4. **Modes, prompts, and flags**:
   - Interactive: `agy` (no initial prompt) or `agy --prompt-interactive=<prompt>` (inherited stdio).
   - Print: `agy --print=<prompt>` (stdin ignored, stdout/stderr piped). Using `--print=<prompt>` safely passes prompts starting with `-` (verified with `--print=-say-DASH-OK`). An empty print prompt (`--print ""`) exits 1 with `error: Error: empty prompt`.
   - Stream: `agy --output-format stream-json --print=<prompt>`.
   - Model & effort: `--model <id>`, `--effort <none|low|medium|high|xhigh|max>`.
   - Access: `read-only` -> `--mode plan --sandbox` (verified `--mode plan` refuses file writes and proposes a plan instead); `workspace-write` -> `--mode accept-edits --sandbox`; `full` -> `--dangerously-skip-permissions`.
   - Native settings: `--settings <inline JSON>`. `statusLine` and `title` run shell commands (`statusLine.command`, `title.command`) and `hooks` is disallowed in declarations; all three are blocked in `native.antigravity.settings`.
5. **Stream JSON format (`--output-format stream-json`)**:
   - Emits NDJSON with a top-level `"event"` discriminator:
     - `{"event":"init", "conversation_id":..., "init":{...}}`
     - `{"event":"step_update", "step_update":{"step_type":"user_input"|"tool"|"agent_response", "state":"ACTIVE"|"DONE", "text_delta":"...", ...}}`
     - `{"event":"result", "result":{"status":"SUCCESS", "response":"...", ...}}`
   - Assistant text arrives incrementally in `step_update.text_delta` when `step_type === "agent_response"`; tool-only `agent_response` steps omit `text_delta`, and the final `DONE` chunk carries the trailing newline.
   - The adapter decoder writes `agent_response` `text_delta` strings to `stdout` (emitting a trailing newline on `end()` only if stdout text did not end with `\n`) and forwards all other JSON events canonically to `stderr`.
6. **Inherited environment**: Verified `agy` runs cleanly both with `ANTIGRAVITY_*` variables stripped and inherited from an enclosing session.

## Evidence log (probes run on 2026-12-21)

- `agy --add-dir <dir> agents`: discovered `troupe-spike` and `troupe-spike-replace` from `<dir>/.agents/agents/*.md`.
- `agy --agent /tmp/.../standalone-agent.md --print ...`: exited 1 (`unknown agent ...`).
- `agy --add-dir <dir> --agent troupe-spike --print ...`: reported custom append codeword, `read_file` tool present, workspace `AGENTS.md` marker present, and MCP tool present.
- `agy --add-dir <dir> --agent troupe-spike-replace --print ...` (`excludeDefaultComponents: true`): reported replace codeword, but listed only `manage_task` as an available tool.
- `agy --add-dir <dir> --agent troupe-replace-star --print ...` (`excludeDefaultComponents: true`, `tools: ["*"]`): exited 1 (`timeout waiting for cascade to start running`).
- `agy --add-dir <dir> --agent troupe-combo --print ...` (combined `.agents/agents/troupe-combo.md` + `.agents/mcp_config.json`): reported both custom codeword and `combo_ping` MCP tool.
- `agy --add-dir <dir> --agent troupe-mcp-test --print ...` (without `--no-server`, shared server): exited 0 and reported custom codeword.
- Local stdio MCP server log confirmed `cwd` matched configured `other-cwd` and `${TROUPE_SECRET_HDR}` remained unexpanded in `args` and `env`.
- Local HTTP MCP server log confirmed `X-Secret-Ref: ${TROUPE_SECRET_HDR}` and `X-Bearer-Ref: Bearer ${TROUPE_SECRET_HDR}` arrived unexpanded on `POST /mcp` (`user-agent: antigravity-client/1.6.1`).
- `agy --output-format stream-json --print ...` (with and without a `read_file` tool call) confirmed exact `init`, `step_update`, and `result` JSON shapes.
