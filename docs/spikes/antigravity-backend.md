# Spike: Antigravity CLI (`agy`) Backend Transport

Date: 2026-12-21. Corrected 2026-12-22: an agent file without `tools:` does not keep the default tools (finding 1).

Question: how can Troupe launch Google Antigravity CLI (`agy`) as a first-class `antigravity` backend while preserving Troupe's guarantees (ephemeral per-run isolation, clean `--show-prompt` preview, secret protection, streaming JSON decoding, and fail-closed validation)?

## Environment tested

| Component | Version |
| --- | --- |
| Antigravity CLI (`agy`) | `1.6.1` |
| Bun | `1.2.22` |
| Host | macOS, arm64 |

## Summary of findings

`agy` 1.6.1 does not expose `--system-prompt`, `--append-system-prompt`, or `--mcp-config` CLI flags, and `settings.json` / `--settings` does not accept system prompt or MCP server keys. However, `--add-dir <dir>` discovers `.agents/` customizations inside an arbitrary ephemeral directory without modifying user or workspace files:

1. **System prompt (`promptMode: append`)**: Putting `.agents/agents/<name>.md` (`mainAgent: true`, `subagent: false`) inside an owner-only (`0700`) temporary directory and launching `agy --add-dir <dir> --agent <name>` appends the Markdown body to Antigravity's system instructions, preserves the workspace's own `AGENTS.md`, and works in both embedded (`--no-server`) and default shared-server modes. It does **not** preserve the default tools by itself:
   - **Without `tools:`** the agent gets six tools and no shell, write, or edit: `generate_image`, `manage_task`, `read_file`, `schedule`, `search_web`, `send_message`. The instructions bundled with `agy` for migrating agents say the same: "an omitted `tools` gets only a small read-only default set".
   - **What Troupe writes**: `tools:` with 15 names, at every access level: `ask_question`, `define_subagent`, `edit_file`, `generate_image`, `invoke_subagent`, `manage_subagents`, `manage_task`, `read_file`, `run_command`, `run_workflow`, `schedule`, `search_web`, `send_message`, `update_steps`, `write_file`.
   - **Where the list comes from**: `agy --help` and the changelog publish no list. The names are what a plain `agy` 1.6.1 session reports when asked for its tools, checked by loading them in an agent file. Two differences: a plain session also has `swarm`, which an agent file cannot name (`tool "swarm" not found in registry`), and the plain session did not report `generate_image`, which stays because agents without `tools:` have it.
   - **No wildcard**: `tools: ["*"]` and `tools: [all]` fail the same way as any unknown name (exit 3, `not found in registry`).
   - **The list goes stale**: a tool added in a later `agy` is missing until it is added to the adapter, and a tool that `agy` removes or renames stops every Antigravity agent with a system prompt from starting. Recheck the list on each `agy` upgrade.
   - **Do not read the list from the stream `init` event**: its `tools` array held the same 60 names with and without an agent file, and lacks `read_file`, `edit_file`, and `write_file`.
   - **MCP tools stay available**: with `tools:` present and a server declared, the agent also has `call_mcp_tool`, `list_resources`, and `read_resource`, and the call reaches the server. The list needs no `mcp(...)` entry; that syntax belongs to permission rules.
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
   - Access: `read-only` -> `--mode plan --sandbox` (verified `--mode plan` refuses file writes and proposes a plan instead, also with the write tools named; see the 2026-12-22 evidence); `workspace-write` -> `--mode accept-edits --sandbox`; `full` -> `--dangerously-skip-permissions`.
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
- `agy --add-dir <dir> --agent troupe-spike --print ...`: reported custom append codeword, `read_file` tool present (the only tool checked, which hid the missing shell and write tools), workspace `AGENTS.md` marker present, and MCP tool present.
- `agy --add-dir <dir> --agent troupe-spike-replace --print ...` (`excludeDefaultComponents: true`): reported replace codeword, but listed only `manage_task` as an available tool.
- `agy --add-dir <dir> --agent troupe-replace-star --print ...` (`excludeDefaultComponents: true`, `tools: ["*"]`): exited 1 (`timeout waiting for cascade to start running`).
- `agy --add-dir <dir> --agent troupe-combo --print ...` (combined `.agents/agents/troupe-combo.md` + `.agents/mcp_config.json`): reported both custom codeword and `combo_ping` MCP tool.
- `agy --add-dir <dir> --agent troupe-mcp-test --print ...` (without `--no-server`, shared server): exited 0 and reported custom codeword.
- Local stdio MCP server log confirmed `cwd` matched configured `other-cwd` and `${TROUPE_SECRET_HDR}` remained unexpanded in `args` and `env`.
- Local HTTP MCP server log confirmed `X-Secret-Ref: ${TROUPE_SECRET_HDR}` and `X-Bearer-Ref: Bearer ${TROUPE_SECRET_HDR}` arrived unexpanded on `POST /mcp` (`user-agent: antigravity-client/1.6.1`).
- `agy --output-format stream-json --print ...` (with and without a `read_file` tool call) confirmed exact `init`, `step_update`, and `result` JSON shapes.

## Evidence log (tools probes run on 2026-12-22, `agy` 1.6.1, `gemini-4-hydrogen-low`)

All runs were headless. Except where a plain session is named, the access and MCP runs went through Troupe's `executeAgent`.

- Agent files with no `tools:`, with the 15 names, and with `swarm`, `"*"`, `all`, or an invented name: the first two started and reported the sets in finding 1; the others exited 3.
- `workspace-write`: `write_file` created a file. `run_command` was auto-denied, as it is in a plain session with the same flags, because headless mode cannot ask. With `permissions: { allow: ["command(*)"] }` in the native settings, the shell ran and wrote a file.
- `read-only`: `write_file`, `edit_file`, `run_command`, `run_workflow`, and a subagent defined with write tools were all refused, and no file appeared. The same subagent probe under `workspace-write` did write its file.
- `read-only` with an allow rule: with `command(*)` the shell ran, but the sandbox blocked its write (`operation not permitted`). With `write_file(*)` the write **succeeded**, as it does in a plain session with the same flags.
- MCP server declared: with `mcp(<server>/*)` allowed, or under `full`, the tool call returned the server's answer; with neither, it was auto-denied.
