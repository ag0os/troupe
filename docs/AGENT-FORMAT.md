# Agent Format

Troupe agents are strict Markdown declarations under `agents/`. The path becomes the binary name: `agents/design/diagram/all.md` builds `bin/design:diagram:all`. A declaration may have a same-stem TypeScript extension that exports `prepare`, `finish` or `dispatch`. The shared runner validates the declaration, composes prompts, selects a backend adapter, and owns execution and cleanup.

The compiler accepts only the fixed roster, the `ROSTER` list in `scripts/agent-compiler.ts`, the wrapper that hands it to the compiler in `lib/agent-format/compiler.ts`. This repository is not a registry for arbitrary extra binaries. The paths and roster in this document are this repository's configuration; another package configures its own through a build definition (see [Building from another package](#building-from-another-package)).

## Declaration schema

Every declaration starts with YAML frontmatter and uses its Markdown body as the system prompt.

```md
---
description: Review a change without editing it
backends: [claude, codex]
promptMode: append
mode: interactive
initialPrompt: "Review {{args}}"
model:
  claude: sonnet
effort:
  codex: high
access: read-only
flags:
  concise:
    type: boolean
    short: c
    description: Keep the review brief
---
Review the requested change. Report findings before summaries.
```

The frontmatter fields are:

| Field | Type and meaning |
| --- | --- |
| `description` | Required nonempty string used by generated help. |
| `backends` | Required nonempty ordered list containing `claude`, `codex`, `antigravity`, or any combination. The first is the default. |
| `promptMode` | `append` or `replace` for every backend, or a map such as `{ claude: replace, codex: append, antigravity: append }`; a backend the map leaves out appends. Each key must be a declared backend. Antigravity supports `append` only (`replace` is rejected). Default: `append`. |
| `mode` | `interactive`, `print`, or `stream`. Default: `interactive`. |
| `initialPrompt` | Prompt template. Default: `{{args}}`. |
| `includes` | Ordered Markdown files under `agents/` or `system-prompts/`. The body comes first, with stable separators between parts. |
| `flags` | Named boolean, string, or enum flags. Each needs a description and may have a one-letter `short`. Boolean flags always default to `false`; `default: true` is rejected because there is no negated form. String flags may have a string default. Enum flags need a nonempty `values` list and may have a default from that list. |
| `model` | Optional model id for each declared backend. |
| `effort` | Claude: `low`, `medium`, `high`, or `max`. Codex: `minimal`, `low`, `medium`, or `high`. Antigravity: `none`, `low`, `medium`, `high`, `xhigh`, or `max`. Real `agy` rejects a model id with an effort suffix combined with a different `--effort`; pair `effort.antigravity` with a family model id such as `gemini-4-neon`, or omit `effort` when naming a suffixed variant. |
| `access` | `read-only`, `workspace-write`, or `full`. |
| `mcp` | Named stdio or HTTP MCP server declarations. |
| `native` | Backend-specific `args` and configuration. This is the escape hatch for behavior that the portable fields cannot express. |
| `passthrough` | Optional boolean. Default: `true`. When `false`, tokens after `--` become positional arguments and never reach the backend. |

Unknown keys fail validation, including unknown nested keys outside the intentionally opaque native configuration objects. Flag names use kebab case. A declaration cannot reuse framework flags or short names, repeat backends, mix stdio and HTTP fields in one MCP server, or provide settings for an undeclared backend.

Use `native.claude.args` and `native.claude.settings`, `native.codex.args` and `native.codex.config`, or `native.antigravity.args` and `native.antigravity.settings`, only for backend-specific behavior. Native argument strings express valued flags, either as `--flag=value` or a `--flag`, `value` pair. An object such as `{ flag: "--verbose" }` inserts that valueless native CLI flag token. Its value must be a valid `--long` or `-s` flag. It does not refer to a declared agent flag. Native declarations cannot take over prompt transport or lifecycle fields owned by the runner. They cannot carry `hooks` either; on Claude an extension can return hooks from `prepare` (see [Prepared Claude settings](#prepared-claude-settings)).

## Prompts and templates

The system prompt is the declaration body followed by `includes` in order. Included files must resolve inside `agents/` or `system-prompts/`; symlink escapes fail compilation. The compiled binary embeds the result and does not read include files at launch.

`initialPrompt` supports:

- `{{args}}`, the positional arguments joined with spaces and trimmed.
- `{{cwd}}`, the effective working directory.
- `{{flag.name}}`, a resolved declared flag.
- One unnested conditional block using `{{#if condition}}`, optional `{{else if condition}}` branches, an optional `{{else}}`, and `{{/if}}`.

A condition is `args`, `flag.<boolean>`, or `flag.<enum> == "value"`. The `args` condition is true only when the space-joined, trimmed positional text is nonempty. An enum comparison value must be one of that flag's declared values.

Nested conditionals, expressions, commands, IO, and unknown or impossible references fail compilation.

`promptMode: append` adds the system prompt to the backend's instructions. `promptMode: replace` replaces them. On Codex, append mode sets `developer_instructions`; this replaces a user's own `developer_instructions` value, although Codex's built-in developer items remain. Replace mode uses an owner-only temporary model-instructions file. On Antigravity (`agy`), append mode writes an owner-only temporary `.agents/agents/troupe-<id>.md` custom agent inside an ephemeral `--add-dir` overlay and selects it with `--agent`; that file names Troupe's fixed tool list for this backend, because an agent file without `tools:` gets no shell, write, or edit tool (the list is not exactly a plain session's: that also has `swarm`, which an agent file cannot name); replace mode is rejected because `agy` 1.6.1 has no prompt-only replace flag and `excludeDefaultComponents: true` strips default tools (see `docs/spikes/antigravity-backend.md`).

What replace removes differs by backend. On Claude Code, `--system-prompt` swaps only the core system block; the environment section, tool list, MCP instructions and CLAUDE.md still arrive as separate messages, and tool schemas travel in the API tools field. On Codex, `model_instructions_file` swaps only the base instructions message; the permissions and sandbox item, skills, collaboration mode, AGENTS.md and the environment context remain, and tool descriptions carry the `exec_command` escalation fields and `apply_patch` grammar. A replace prompt therefore has to restate the conduct the default prompt carried (shell conventions, how to report permission rejections), not the tools. This behavior was observed against Claude Code 2.1.332 and Codex CLI 0.172.0.

## Command line

Every binary owns these framework options:

```text
--backend <declared-backend>
--cwd <dir>
--model <id>
--print
--show-prompt
-h, --help
```

`--backend` is the only backend selector. Without it, the first declared backend is used. There is no environment-based backend selection. Backend executables are found on `PATH`; `CLAUDE_PATH` is not read.

Options before a standalone `--` are parsed strictly. They must be framework options or flags declared by that agent. Positionals before `--` feed `{{args}}`. Backend flags go after `--` and are preserved byte for byte:

```bash
shepherd --backend claude -- --resume SESSION_ID
shepherd --backend codex -- resume --last
```

With `passthrough: false`, nothing is forwarded. Tokens after `--` are appended to the agent's positionals instead. Webfetch uses this form so a URL or prompt after `--` cannot become a Claude flag.

`-h` and `--help` print generated help without running preparation or a backend. `--show-prompt` also launches no backend. It runs preview-safe preparation and prints one selected backend in this envelope:

```text
Backend: <claude|codex|antigravity>
--- System prompt ---
<text>
--- Initial prompt ---
<text>
--- Argv ---
["executable", ...]
```

Secrets are redacted in previews. Print mode captures and buffers backend output, then writes it when the backend exits. Stream mode decodes backend JSON lines as they arrive. Interactive mode inherits terminal IO.

On a normal exit (help, version, parse errors, preview, a run and a dispatch `exit`) the binary waits, without a time limit, until the writes it made through the runner to stdout and stderr have completed, whatever their size, for a destination that is open and accepts output. That is not a promise that a downstream reader has consumed them or that a terminal has shown them, and output an extension writes directly is outside it. A terminating signal (SIGHUP, SIGINT, SIGQUIT, SIGTERM) ends the wait, abandons what is still pending and exits with 128 plus the signal number; so does the wait before the backend spawns.

For Claude children, the runner removes an inherited `CLAUDE_PROJECT_DIR`. It does not set `CLAUDE_FORGE_DIR`.

## Extensions

A declaration may have a same-stem `.ts` file that exports `prepare`, `finish`, or both. Both hooks may be synchronous or asynchronous. `prepare(ctx)` receives resolved flags, positionals, the verbatim backend passthrough, cwd, backend, the resolved framework or declaration model (`ctx.model`), whether the model came from `--model`, effective mode, preview state, the compiled spec, an abort signal, and a cancellable `runCommand` helper. `runCommand({ argv, cwd?, env? })` returns a promise for `{ exitCode, stdout, stderr }`. Preparation may return:

- extra system prompt fragments or a replacement initial prompt;
- Claude allow rules and additional directories;
- `claudeSettings`, Claude settings computed for this launch, lifecycle hooks included (see [Prepared Claude settings](#prepared-claude-settings));
- an interactive Claude session name;
- a launch model or effort, with an explicit framework `--model` taking precedence;
- an absolute Codex home, passed to Codex as `CODEX_HOME` and never put on argv;
- a new cwd or validated flag overrides;
- `env`, variables added to the backend's environment on either backend;
- messages for before or after execution;
- an early exit with an exact message, stream, and code.

`dispatch(argv, ctx)` sees the raw argv before the CLI parser, with the caller's `cwd` and `env`, so a routed program receives flags the framework would reject or answer itself. It returns `undefined` to leave the argv to the parser, or data: `{ exec: { file, args, cwd, env } }`, an absolute file run with no shell, its arguments unchanged, an absolute working directory and variables added to the caller's environment; or `{ exit: { message, code, stream } }`. The runner validates the result, spawns `exec` with inherited stdio, forwards SIGHUP, SIGINT, SIGQUIT and SIGTERM, and exits with the program's code, or 128 plus the signal that ended it. The extension never spawns. Shepherd uses it for `shepherd tool <package> <tool>`.

`finish(result, ctx)` runs only in print mode. `result` contains captured stdout, stderr, exit status, and any operational failure. The hook returns the final streams and exit code. Preparation commands and backend children are tracked by the runner so cancellation, waiting, listener removal, and temporary-resource cleanup have one owner.

Execution notices do not belong in print payloads. In particular, the PR review and Git fix agents do not emit a `Detected PR` notice under `--print`.

Extensions must not do work at module import time. Static inspection permits declarations and side-effect-free constants, imports from packages, builtins, `lib/agent-format/`, and `lib/shepherd/`, plus text imports of `.md` files under `system-prompts/`. The text-import exception lets an extension compose dynamic prompt layers without executing another module. In preview, preparation must not write files, start network work, or print.

Extensions return runner data, not raw backend commands. Use `runCommand` for git, `gh`, or another preparation child. Never spawn the backend from an extension.

### Prepared Claude settings

`claudeSettings` is for settings that depend on the launch, such as a hook that calls a binary at a path known only at run time. It accepts these keys and no others:

| Key | Value |
| --- | --- |
| `hooks` | Event names mapped to lists of `{ matcher?, hooks: [{ type, ... }] }`, in Claude Code's own format. Handler fields are passed unchanged; one set to `undefined` is left out. |
| `autoCompactWindow` | A positive whole number of tokens. Claude Code documents a minimum of 100000 and caps the value at the model's window; Troupe checks neither. |
| `precomputeCompactionEnabled` | A boolean |
| `idleCompaction` | A boolean |

```ts
import type { Prepare } from "troupe";

export const prepare: Prepare = (ctx) => {
	if (ctx.backend !== "claude" || ctx.mode !== "interactive") return {};
	const notice = {
		type: "command",
		command: "'/opt/example/bin/notice' 2>/dev/null || true",
		timeout: 3,
	};
	return {
		claudeSettings: {
			autoCompactWindow: 700000,
			hooks: {
				UserPromptSubmit: [{ hooks: [notice] }],
				SessionStart: [{ matcher: "resume|compact", hooks: [notice] }],
			},
		},
	};
};
```

The rules, each with its reason:

- **A prepared key replaces the same key in `native.claude.settings`**, as a prepared model or effort replaces the declared one: `prepare` knows the launch, the declaration does not. Other declared keys stay. The result travels in one `--settings` argument.
- **A declaration still cannot carry `hooks`.** Hooks were left out of the format by decision (D-007), because the only ones then were fixed reminders that the prompt can carry. A hook computed for one launch belongs in the extension (D-042). Prepared hooks are therefore the only hooks Troupe passes, and it has no lists to combine. Claude Code adds them to the hooks in the user's own settings.
- **`claudeSettings` cannot grant permissions.** Rules and directories go through `extraAllowRules`, which adds to the declared lists and never removes a `deny`. `permissions` and every other unlisted key are refused, because many Claude settings change what a session may do and new ones keep appearing. The `PreToolUse` and `PermissionRequest` hook events are refused because their answer can approve a tool call that no rule allows, and Troupe cannot know what a command will answer. This keeps Troupe's own permission rules in one place; it does not confine a hook, which is a program that runs as the user.
- **Other backends refuse it.** Nonempty `claudeSettings` on Codex or Antigravity fail preparation, as `extraAllowRules` do, so an agent never runs without the behavior its author counted on. Return them only when `ctx.backend === "claude"`.

Troupe checks the shape described here: that `claudeSettings` is a plain object, the four keys and their types, that an event name is letters only and starts with a capital, the lists under each event, that every handler has a `type` and holds only JSON values, and that a `command` handler has a `command` string and, if any, a numeric `timeout`. A value that does not fit fails preparation with the name of the field, and nothing launches. Troupe does not check Claude Code's own rules beyond that: which events exist, or what else a handler may hold. Claude Code skips an entry it does not accept and keeps the rest; in print mode it lists the skipped entries on stderr with text output and says nothing with `stream-json` output (seen on 2.1.358).

`--show-prompt` prints the settings in full and a launch puts them on argv, so keep secrets out of them. They apply in every mode; check `ctx.mode` when only an interactive session should have them. A `--settings` that the user passes after `--` replaces Troupe's: Claude Code reads only the last `--settings` on the command line (seen on 2.1.358), so the declared settings, the declared and prepared permissions, a `deny` included, and the prepared hooks are all dropped for that launch.

## Backend mapping

| Portable concern | Claude | Codex | Antigravity (`agy`) |
| --- | --- | --- | --- |
| Append prompt | `--append-system-prompt` | `-c developer_instructions=...` | `--add-dir <overlay>` + `--agent troupe-<id>` (owner-only temp `.agents/agents/troupe-<id>.md`) |
| Replace prompt | `--system-prompt` | `-c model_instructions_file=...` with an owner-only temporary file | Rejected (`agy` 1.6.1 has no prompt-only replace without losing default tools) |
| Interactive mode | `claude [flags] -- prompt` with inherited IO | `codex [flags] -- prompt` with inherited IO | `agy [flags]` (or `--prompt-interactive=<prompt>` when nonempty) with inherited IO |
| Print mode | `--print` | `codex exec`; stdin is ignored | `--print=<prompt>`; stdin is ignored |
| Stream mode | `--print --output-format stream-json --verbose` | `codex exec --json`; stdin is ignored | `--output-format stream-json --print=<prompt>`; stdin is ignored |
| Model | `--model` | `-m` | `--model` |
| Effort | `--effort` | `-c model_reasoning_effort=...` | `--effort` |
| `read-only` access | `--permission-mode plan` | `-s read-only` | `--mode plan --sandbox` |
| `workspace-write` access | `--permission-mode acceptEdits` | `-s workspace-write` | `--mode accept-edits --sandbox` |
| `full` access | `--permission-mode bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` | `--dangerously-skip-permissions` |
| MCP | Inline Claude JSON | Inline `mcp_servers` TOML configuration | Owner-only temp `.agents/mcp_config.json` inside the `--add-dir` overlay |
| User configuration | Inherited unless the declaration supplies native settings | Inherited unless the declaration supplies native configuration; print and stream skip the Git check only outside a worktree | Inherited unless the declaration supplies native `--settings` |

Native arguments are added before the user's post-`--` tail. The adapter owns final prompt placement. Empty settings and empty MCP configuration are omitted. The Antigravity `access` mapping above is proposed and remains open (D-014 extension).

A stdio MCP `cwd` works on Codex and Antigravity, not Claude. Compilation rejects it if Claude is among the declared backends. Claude expands `${...}` in its MCP JSON, so for Claude-declared agents compilation also rejects a literal `${` that is not one of Troupe's supported secret references.

On Antigravity, every agent with a system prompt gets the same fixed tool list, whatever its `access`: `ask_question`, `define_subagent`, `edit_file`, `generate_image`, `invoke_subagent`, `manage_subagents`, `manage_task`, `read_file`, `run_command`, `run_workflow`, `schedule`, `search_web`, `send_message`, `update_steps`, and `write_file`. A declaration cannot change it. Tools of declared MCP servers come on top. The list is the tools of a plain `agy` 1.6.1 session that an agent file can name, plus `generate_image`, which the plain session did not report but an agent file without `tools:` gets. It was read and checked on 2026-12-22; `swarm` is left out because `agy` rejects it in an agent file. `agy` has no wildcard, so the list goes stale: a tool added in a later `agy` is missing until Troupe adds it, and `agy` refuses to start an agent that names a tool it has removed or renamed (see `docs/spikes/antigravity-backend.md`).

What those tools may do is decided by `access` and by permission rules. Headless runs auto-deny `run_command` under `read-only` and `workspace-write` and still exit `0`; `workspace-write` allows file edits. To run commands headless, use `access: full` or a `permissions.allow` rule such as `command(*)` under `native.antigravity.settings`. An allow rule also applies under `read-only`: `command(*)` lets commands run inside a sandbox that blocked writes when tested, but `write_file(*)` lets the agent write files.

On Antigravity, headless (`print` and `stream`) runs auto-deny MCP tool calls and still exit `0` unless the declaration sets `access: full` or configures an explicit `permissions.allow` rule under `native.antigravity.settings` (for example `permissions: { allow: ["mcp(<server>/*)"] }`). An allow rule lifts that auto-denial only for the servers it names; calls to other servers are still auto-denied and the run still exits `0`. Troupe does not add MCP allow rules automatically.

## MCP servers and secrets

An MCP server uses either stdio transport:

```yaml
mcp:
  search:
    command: npx
    args: [example-search-mcp]
```

If a stdio server reads a token from its inherited environment, export that token before launching the agent and keep it out of the declaration. Interpolated stdio `command`, `args`, `env`, and `cwd` values are rendered directly into backend MCP configuration (on argv for Claude and Codex, and in the temporary overlay file for Antigravity). Do not put a secret in those fields.

or HTTP transport:

```yaml
mcp:
  private-api:
    url: https://api.example.com/mcp
    headers:
      Authorization: "Bearer ${cmd:op item get 'Example MCP' --fields password --reveal}"
      X-Account: "${env:EXAMPLE_ACCOUNT}"
```

`${env:NAME}` reads the launch environment. `${cmd:...}` is split into an argv array with quote and backslash handling and is executed without a shell in the effective cwd. Shell operators, globbing, and variable expansion are rejected. The command must exit successfully and return nonempty output. Expansion is single-pass.

Interpolated HTTP header values are the protected case. On Claude and Codex they stay out of argv and generated backend configuration and are exported to the child environment under generated `TROUPE_MCP_*` variables: Claude receives `${VAR}` in its inline MCP JSON, and Codex receives `env_http_headers` (literal Codex headers use `http_headers`). A process owned by the same macOS user can see that child environment with `ps eww`. Because `agy` 1.6.1 does not expand `${VAR}` in MCP headers, Antigravity instead writes resolved HTTP header values into `.agents/mcp_config.json` (mode `0600`) inside a `0700` `--add-dir` overlay directory, never places them on argv, and adds no generated `TROUPE_MCP_*` variables. The runner removes that overlay on normal exit, errors, and `SIGHUP`/`SIGINT`/`SIGTERM`/`SIGQUIT`, with known limits: because the overlay is passed with `--add-dir`, the agent can read that file even under `read-only` (observed in review), printed content can remain in `agy`'s saved transcript, and `SIGKILL`, any other unhandled fatal signal, or a crash leaves the file on disk. No roster agent currently uses secret interpolation; the mechanism remains available to declarations.

Only compiled declarations can name interpolation commands. Project files cannot inject them. Compilation, help, and preview never execute secret commands. Explicitly launching the agent is consent to execute them. Every interpolated value is redacted in previews. On Claude and Codex, interpolated stdio values still appear in the real backend configuration on argv and are visible to a same-user process listing; on Antigravity, they are written to the same overlay file.

Troupe's interpolation boundary does not disable inherited backend configuration. Codex may automatically mark a Git project trusted in `~/.codex/config.toml`. Once trusted, that project's `.codex/` MCP servers, hooks, rules, and developer instructions are loaded by Codex itself. A first-run Codex TUI prompt can also consume an automatically submitted interactive prompt. Review backend configuration and project trust independently of Troupe declarations.

## Compilation and publication

The compiler is strict. Every discovered Markdown source for the supported roster is a declaration. It requires the exact roster and rejects a non-test `.ts` file unless it is a valid same-stem extension. Declaration, include, template, interpolation, extension, and roster failures name the source and field when possible.

Use:

```bash
bun run compile:all
bun run compile:all --dry-run
bun run compile:all --no-prune
bun run compile -- design:designer
bun run watch
```

`compile`, `compile:all`, and the watcher share one compiler. A full build validates all sources, builds every binary serially in a temporary directory on the same filesystem as `bin/`, verifies outputs, then renames them into place. A failure before publication leaves `bin/` untouched. A failure after renaming begins is reported as a partial update. A successful full build prunes binaries outside the roster unless `--no-prune` is used. `--dry-run` validates and reports without writing.

The watcher observes exactly `agents/` and `system-prompts/` and rebuilds the full roster after a change. Generated files in `bin/` are never edited by hand.

### Building from another package

`troupe/compiler` takes an `AgentBuildDefinition`. Relative paths resolve against `consumerRoot`, and every root except `outDir` must lie within it, judged at its real location, so a symlink leading outside is refused too; a refusal names the root and field. `outDir` may be anywhere except where publication would destroy or ignore inputs: it may not contain the consumer root or any configured root, and no root may sit under a `.troupe-build-` or `.agent-build-` name beside it. A root may contain `outDir`, but no declaration, include, extension, or module the extension loads by relative path, directly or through its helpers, may come from inside `outDir` or those temporary directories. The checked boundary is exact: a relative value import must name a file, a `.ts` file without its extension, or a directory holding `index.ts` and no `package.json`; any other form (a directory with a `package.json`, a directory without `index.ts`, another extension) is refused because its selected module cannot be established, so name the file explicitly. The same rules apply to the whole relative import closure of every accepted helper, before any build: each module a helper loads by relative path must have an established form, lie under an extension code root and avoid the compiler's own locations, and a helper's text import follows the text-import rules. Absolute or `file:` specifiers and dynamic loads whose specifier is not a string literal cannot be established and are refused. Type-only imports load nothing and are not followed. Bare package imports are not checked. A declaration file that is itself a symlink is refused, in discovery and when compiled by its link path; declarations inside a symlinked directory are unaffected. The declaration root's `local/`, and its real target if it is a symlink, is never discovered, compiled or watched, and no configured input or watch root may sit under it. An include from a symlinked `local/`'s target is refused. A declaration may still include a file from an ordinary, non-symlinked `local/` directory through the declaration root, as before; edits to that file do not trigger the watcher.

| Field | Default | Meaning |
|---|---|---|
| `consumerRoot` | required | The package root |
| `declarationRoot` | `agents` | Declarations and their same-stem extensions; nested paths give colon names, and its `local/` is never compiled |
| `includeRoots` | the declaration root and `system-prompts` | Roots an include's realpath must stay under |
| `extensionCodeRoots` | none | Roots whose modules an extension may import by relative path |
| `extensionTextRoots` | `system-prompts` | Roots whose `.md` files an extension may import as text |
| `roster` | required for `planBuild`, `publish` and `startWatcher` | The exact names a full build publishes |
| `outDir` | `bin` | Output directory |
| `protectedOutputs` | none | Names in `outDir` that pruning never removes |
| `watchRoots` | every root above except `outDir` | Directories the watcher watches |
| `stamps` | none | `BuildStampPolicy` per binary name; only named agents are stamped |

Under a `file:` folder dependency Bun installs the package as per-file links into the folder and runs its modules from the folder's real location, where no `node_modules` exists. Run the consumer's build scripts with `bun --no-install` and `NODE_PATH=<consumer>/node_modules`: without them Bun auto-installs the compiler's own imports from its global cache, at whatever versions are newest there rather than the consumer's locked ones. The bundler never auto-installs, so the default builder sets `NODE_PATH` for `bun build` itself whenever the runtime lies outside the consumer root (`BuildRequest.dependencyRoot` tells a custom builder the same). The compiled-consumer tests in `scripts/stage-troupe.test.ts` run this way.

This repository has one such consumer: the extracted Shepherd package at `extractions/shepherd/`, which depends on `troupe` as `file:../.troupe-dist/troupe`. `bun run setup:extractions` (`scripts/setup-extractions.ts`) prepares it: it stages the distribution into the ignored `extractions/.troupe-dist/troupe/`, runs the package's `bun install --frozen-lockfile`, reinstalls when a restage changes the staged inventory, links `extractions/.troupe-dist/node_modules` to the package's `node_modules` so the stage's own imports resolve to the package's locked copies, and runs the package's resolution guard (`scripts/resolution.ts`, under `--no-install` and `NODE_PATH`), failing unless every runtime dependency resolves to the package's copy at its `bun.lock` version. Root TypeScript, Biome and `bun test` sweep the package too, so root checks assume setup ran; a fresh checkout runs `bun install`, then `bun run setup:extractions`, before its first commit. The package has its own gates (`bun run typecheck`, `bun run check` and `bun test` inside `extractions/shepherd/`), and `bun scripts/check-extraction-gates.ts` proves each root and package gate fails on a planted type, lint and test error. Shepherd's own documentation now lives in the package, at `extractions/shepherd/docs/` (`PACKAGES.md`, `SHEPHERD.md`, `SHEPHERD-EVALS.md`, `SETUP.md` and `STAMPS.md`); the first four keep transitional copies under `docs/` until the package leaves this repository.

`compileAgent` builds one declaration under the declaration root and needs no roster. The watcher ignores its own writes to `outDir` and the temporary build directories beside it. Generated entries import the CLI and runner from the compiler's installed distribution and fail before building when either file is missing. This repository's wrappers in `scripts/` supply its definition: the roots and roster above, `lib/agent-format/` and `lib/shepherd/` as code roots, outputs of other `compile:*` scripts protected, and `agents/` and `system-prompts/` watched.

### Stamps and provenance

An agent is stamped only when `stamps` maps its binary name to a `BuildStampPolicy`; no name is special, so any agent can be stamped and Shepherd can be built unstamped. A policy has three operations. `capture(context)` runs before the declaration is read and returns a `CapturedBuildStamp`: a source `manifest` and JSON-serializable `provenance`. `recheck(context, captured)` runs after every binary is built and before the first is renamed into place; it returns the current manifest, and publication is refused, with previous outputs left as they were, unless its `source` equals the captured one. `versionLine(agentId, captured)` is the text the binary prints for `--version`, answered after any `dispatch` export and before argument parsing. A source error is reported before a capture error, and a dry run validates without capturing. `publish` returns the captured stamps by name, and `compileAgent` returns its agent's.

`troupe/provenance` supplies the identity helpers. `buildManifest(domain, files)` frames files under an explicit domain, so identity families never collide and a historical identity keeps its own domain. `readSourceInputs(definition)` reads one origin's explicit membership from disk: listed files that must exist, trees walked recursively, explicit exclusions, and the paths whose executable status counts. Git ignore rules play no part, and symlinks and nonregular entries are refused. Each origin records its revision and package prefix when given, otherwise `"unknown"`, and its dependency identity when supplied. `combineSourceInputs(domain, inputs)` names every file `<origin>/<path>`, so equal relative paths in two origins never collide, and frames executable status. Restaging the installed distribution while a build runs is not supported; a policy that hashes it compares identity once, after every binary is built and before the first rename, so a change still present then refuses publication, and a change reverted before that point or made after it is not detected. The framework origin's root is the real directory the installed compiler runs from, derived from the `realpath` of an installed file such as `lib/agent-format/compiler.ts`, never `node_modules/troupe` walked directly: Bun 1.2.22 installs a `file:` dependency as per-file symlinks, which `readSourceInputs` refuses (1.4.4 uses hardlinks).

This repository's wrappers stamp `shepherd` with the v1 adapter `legacyStampPolicy` from `scripts/shepherd-source.ts`, unchanged in membership and line. `scripts/shepherd-source-v2.ts` defines the package-relative v2 membership (`troupe-agent-source-v2`, origins `framework/troupe` and `package/shepherd`); the extracted package stamps its own builds with it, as its `docs/STAMPS.md` describes, and nothing this repository ships uses it yet. `scripts/ownership.ts` lists every Shepherd and compatibility location, the extracted package and the transitional extraction proof scripts among them, and its test keeps generic code from importing them.

## Authoring checklist

1. Edit the roster declaration at `agents/<path>.md`.
2. Put portable behavior in frontmatter and the system prompt in the body.
3. Add a same-stem extension only for dynamic preparation or print result transformation.
4. Use `native.claude`, `native.codex`, or `native.antigravity` only when the portable schema cannot express the requirement.
5. Run the binary with `--help` and `--show-prompt` for each declared backend. These commands do not launch a backend.
6. Run `bun run check`, `bun run typecheck`, `bun test`, and `bun run compile:all`.
