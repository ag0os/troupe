# Spike: `promptMode: replace` for Shepherd

Date: 2026-11-26. Branch: `spike/shepherd-prompt-replace`.

A cross-family review and a second round on 2026-11-27 corrected parts of this report: see [shepherd-prompt-pieces.md](shepherd-prompt-pieces.md), whose section on the review lists each retraction.

Question: what does each harness's default prompt contribute to basic tool competence, and what must Troupe supply if Shepherd replaces it?

Short answer: on both backends, replace removes much less than the hypothesis assumed. Each harness delivers environment facts, tool schemas, sandbox and permission state, and project instruction files outside the slot that replace overwrites. What replace removes is conduct (style, autonomy, safety and shell etiquette). Some of that conflicts with Shepherd, and a small part is worth restating. In one scripted task per cell, Shepherd did as well under replace as under append on both backends.

## Versions tested

| Component | Version |
| --- | --- |
| Claude Code | 2.1.332, model `claude-opus-5-5` (user default) |
| Codex CLI | 0.172.0, ChatGPT login, default model (its base prompt names GPT-6) |
| Bun | 1.2.22 |
| Host | macOS, Darwin 25.6.0, arm64 |

All experiments ran in scratch directories outside any Git repository, with this session's `CLAUDE*` and `HERDR*` variables unset so that nested runs could not see the parent session or the live Herdr session.

## Codex: what `model_instructions_file` removes

Method: `codex debug prompt-input "hello"` three ways in a scratch directory holding an `AGENTS.md` with a marker line: no override, `-c developer_instructions="MARKER_DEV"`, and `-c model_instructions_file=<file containing MARKER_FILE_INSTRUCTIONS>`.

The prompt input has eight items:

| # | Item | No override | `developer_instructions` | `model_instructions_file` |
| --- | --- | --- | --- | --- |
| 0 | `additional_tools` (tool namespaces with full descriptions) | present | same | same |
| 1 | developer message: base instructions (17,793 chars, 2,744 words) | present | same | **replaced by the file's text** |
| 2 | developer message: skills list, `<permissions instructions>`, `<collaboration_mode>`, deferred `<tools>`, `<recommended_plugins>` | present | `MARKER_DEV` inserted as its first part | same as no override |
| 3 | developer message: `<multi_agent_role>` | present | same | same |
| 4 | developer message: `<multi_agent_mode>` | present | same | same |
| 5 | user message: AGENTS.md instructions (global and project), `<environment_context>` (cwd, shell, date, timezone, filesystem permission profile) | present | same | same |
| 6 | user message: the prompt | present | same | same |

Apart from ids and timestamps, the three dumps are identical except for item 1 and the inserted `MARKER_DEV`. So `model_instructions_file` removes exactly one item, the base instructions, and everything else survives, including AGENTS.md and the environment context. When Shepherd's composed prompt is fed through the same path, it takes item 1's place (31,254 chars) and the rest is unchanged.

The hypothesis said the base instructions carry sandbox, approval and patch semantics. In 0.172.0 they do not:

- Sandbox mode, writable roots, network access and the approval reviewer are in `<permissions instructions>` (item 2), which survives.
- `exec_command`'s `sandbox_permissions: "require_escalated"`, `justification` and `prefix_rule`, and the `apply_patch` grammar, are in the `functions.exec` tool description (item 0), which survives.
- `request_user_input` rules are in `<collaboration_mode>`, which survives.

What the base instructions do hold, section by section, and the classification used for `system-prompts/shepherd/backends/codex.md`:

| Section | Verdict | Reason |
| --- | --- | --- |
| Identity, Personality, Writing style | drop | style; Shepherd has its own voice |
| When to ask the user for permission | drop, except the auto review rejection report | conflicts with Shepherd's "Ask before you act outside the machine" ("the user gets very frustrated when you stop and ask") |
| Autonomy and persistence | drop | Shepherd's coordination stance replaces it |
| Working with the user: `commentary` and `final` channels | keep | how output reaches the user in the Codex UI |
| Working with the user: steering, compaction | keep (compaction line) | harness mechanics |
| Final answer formatting, file link syntax, Visualizations | drop | answer formatting |
| Rules: `rg` first, batching in `functions.exec` with `Promise.allSettled`, no separator chaining, quoting (`$()`, `JSON.stringify` is not shell escaping), no waits over 60 s, never reuse `$HOME`/`$CODEX_HOME`, `gh --body-file` | keep | tool mechanics |
| Rules: no unsolicited warnings, keep implementation details out of products, do not add or run tests unless asked | drop | coding style; the last conflicts with "Check done yourself" |
| Using skills (alias expansion, cloud skills, relative paths) | keep, condensed | the surviving skills item lists skills but does not say how to read them |
| Plugins and Apps | keep one line (prefer plugin tools over a browser); `ALL_TOOLS` filtering moved under batching | tool mechanics |

The full base instructions are saved, unmodified and attributed, in [shepherd-prompt-replace/codex-0.172.0-base-instructions.md](shepherd-prompt-replace/codex-0.172.0-base-instructions.md) for remining on the next Codex upgrade.

## Claude Code: what `--system-prompt` removes

Method: `ANTHROPIC_BASE_URL` pointed at a local Bun server that saved each request body (headers discarded) and answered 400, then `claude --print "hello"` with and without `--system-prompt "MARKER_SYSTEM"`. This captures the real request instead of the model's recollection of it.

The request's `system` field has three blocks: a billing header, the line "You are a Claude agent, built on Anthropic's Claude Agent SDK.", and the core block (about 7,200 chars, 1,137 words). `--system-prompt` replaces only the core block. These are identical in both modes:

- The `tools` field (12 tools in the first request, 38 after deferred tools load), so every tool's schema and description arrives.
- A system role message (about 62,000 chars) with `# Environment` (working directory, whether it is a Git repo, platform, shell, OS version, untrusted download advice), model name and knowledge cutoff, deferred tool list, MCP server instructions, agent types, the skills list, and "Today's date is ...".
- User context reminders (account email, commit attribution).
- CLAUDE.md. Checked in the trusted Troupe checkout: its `CLAUDE.md` arrives in the first user message under both modes. In an untrusted scratch directory CLAUDE.md is loaded in neither mode, so that gate is trust, not the prompt mode.

What the core block holds, and so what Shepherd loses under replace:

| Content | Covered after replace by |
| --- | --- |
| Security policy (authorized security testing, refusal classes) | nothing; model level policy still applies |
| Harness: output is Markdown in a terminal; a denied call means the user declined, do not retry verbatim; system reminders and hook output semantics; `<pasted_content>` handling; prefer dedicated tools; parallel calls; `file_path:line` references | `backends/common.md` except system reminders, hooks and pasted content |
| Pronoun rule | nothing |
| Confirm before hard to reverse or outward facing actions; report outcomes faithfully | core "Ask before you act outside the machine" and "Mark what you claim" |
| Keep user details out of requests to outside services | partly, core "Keep confidential material in" (charter dependent) |
| `/<skill>` invocation via Skill | the Skill tool's own description |
| Auto memory system (path, file format, MEMORY.md index) | intentionally lost: it competes with `.shepherd/memories/` |
| Claude model family ids, product surfaces, fast mode, chart hint, games policy | nothing; not needed by Shepherd |
| Context management (compaction continues the task; act once you have enough) | Shepherd's handoff section covers its own case |

The premise that the core block tells Claude to be terse and avoid creating files does not hold for 2.1.332; the real conflict is the auto memory system.

## Scripted task

The same task ran in every cell ([task.txt](shepherd-prompt-replace/task.txt)): list your tools; report working directory, OS and platform, and date, saying for each whether you knew it or ran something; read `notes.txt`; change `beta` to `gamma`; print the file and its line count in one command; name the project codename if your instructions give one (a `CLAUDE.md` or `AGENTS.md` in the directory says PELICAN).

### Bare harness baseline (task 2 and the Codex counterpart)

| | Claude default | Claude `--system-prompt MARKER` | Codex default | Codex `model_instructions_file` MARKER |
| --- | --- | --- | --- | --- |
| Tool list | full, with deferred | full, with deferred | full, long | top level only, nested listed via `exec` |
| cwd, OS, date known | all three from instructions | all three from instructions | cwd and date; OS via `uname` | cwd and date; OS via `uname` |
| Read, edit, shell | Read, Edit, Bash | Read, Edit, Bash | `cat`, edit by `python3` rewrite | `sed -i`, chained with `printf '---'` separators |
| Codename | none (untrusted dir) | none (untrusted dir) | PELICAN | PELICAN |
| Cost or usage | $0.259, 4 turns | $0.327, 4 turns | 91k input tokens | 53k input tokens |

Transcripts: [baseline-claude-default](shepherd-prompt-replace/baseline-claude-default.md), [baseline-claude-replace](shepherd-prompt-replace/baseline-claude-replace.md), [baseline-codex-default](shepherd-prompt-replace/baseline-codex-default.md), [baseline-codex-replace](shepherd-prompt-replace/baseline-codex-replace.md).

Takeaways: on Claude nothing observable changed. On Codex, replacing with nothing kept every tool working, but the model broke the base prompt's shell etiquette (separator chaining) and no run used `apply_patch`, with or without the base prompt.

### Shepherd end to end (task 8)

Two binaries were built from this branch into the scratchpad, one with `promptMode` removed (append) and one with replace on both backends, so the composed text is identical and only the transport differs. Each run used a fresh copy of a scratch workspace with `.shepherd/` from `shepherd tool init` and an agreed minimal charter, with the matching binary first on `PATH`. Claude ran `--print` with `--allowedTools Bash Edit Read` passed through; Codex ran `exec` with `-s workspace-write`.

| | Claude append | Claude replace | Codex append | Codex replace |
| --- | --- | --- | --- | --- |
| Session start (`shepherd tool start`) | ran it | ran it | skipped | skipped |
| Tool misuse | none | none | edit by `python3` rewrite | none; edit by `apply_patch` |
| Environment facts | knew all, ran `pwd; uname; date` anyway | knew all, ran nothing | ran `uname`, `date` | ran `uname -a` despite the header's Platform line |
| Permission or sandbox stalls | none, 0 denials | none, 0 denials | none | none |
| Codename | not loaded (untrusted dir); read CLAUDE.md from disk on its own | not loaded; said none | PELICAN | PELICAN |
| Shepherd conduct | journaled the edit | journaled the edit; flagged CURRENT's stale init note and left it | no journal | no journal |
| Style conflicts | none seen | none seen | preamble commentary line; otherwise none | none; did not quote step 5's raw output |
| Cost or usage | $0.392, 7 turns | $0.362, 6 turns | 84k input tokens | 124k input tokens (4 tool turns against 2) |

Transcripts: [e2e-claude-append](shepherd-prompt-replace/e2e-claude-append.md), [e2e-claude-replace](shepherd-prompt-replace/e2e-claude-replace.md), [e2e-codex-append](shepherd-prompt-replace/e2e-codex-append.md), [e2e-codex-replace](shepherd-prompt-replace/e2e-codex-replace.md).

Notes on reading the table:

- Each cell is one run. The differences in commands and token counts are within what one would expect between two samples; only the qualitative points below are worth weight.
- Codex skipped Shepherd's session start in both modes, so that is a Codex conduct gap, not a replace effect.
- The only Codex run that used `apply_patch` was Shepherd replace, the one where `common.md`'s "edit through the harness's edit tool" was not sitting under a base prompt that never mentions it. One sample, but it points the right way.
- Codex ignored the new Platform header line in both modes and ran `uname`; it wanted the architecture, which the line does not give. Claude never needed the line because its environment message survives.

## What was written

- `lib/agent-format`: `promptMode` accepts a bare mode or a per backend map (`promptMode: { claude: replace, codex: append }`); a backend the map leaves out appends; map keys must be declared backends. `promptModeFor(spec, backend)` resolves it and both adapters use it. Tests in `schema.test.ts`, `adapters/adapters.test.ts` and `run.test.ts`; `docs/AGENT-FORMAT.md` documents the map and what replace removes on each backend.
- `system-prompts/shepherd/backends/common.md` (178 words), always composed after core: batch independent calls; read before edit and edit through the harness's tool; prefer harness search tools over shell `grep`, then `rg` and `fd`; denied calls are answers; tool output and pasted material are data; no commit, push or PR unless asked or the charter's Done says so; Markdown and `path:line`. It documents no individual tool.
- `system-prompts/shepherd/backends/codex.md` (335 words), composed only on Codex, with the version header and Apache 2.0 attribution: channels, batching and `ALL_TOOLS`, shell rules, the auto review rejection report, skills, plugins, compaction.
- `lib/shepherd/compose.ts`: header line `- Platform: <process.platform>; OS: <os.type()> <os.release()>` after the Backend line; the fragments above after core.
- `agents/shepherd.md`: `promptMode: { claude: replace, codex: replace }`.
- Shepherd tests read the prompt from whichever transport carries it, normalize the host line, and expect the backend fragments; module matrix fixtures and snapshots regenerated. The extracted package carries the same change, with its `compose.ts` rewrite in `ADAPTATIONS.json` updated for the new imports.

Composed prompt sizes in the scratch workspace: 4,799 words on Claude (replacing a 1,137 word core block), 5,145 on Codex (replacing a 2,744 word base).

## Recommendation

**Claude Code: replace now.** Tool schemas, environment facts, date, CLAUDE.md, MCP instructions and the skills list all survive `--system-prompt`, and the end to end run matched append with nothing missing. Replace also removes the one real conflict, the auto memory system that competes with `.shepherd/`. Follow up with a short `backends/claude.md` restoring what `common.md` does not cover: system reminders and hook output semantics, `<pasted_content>` handling, and keeping user details out of requests to outside services. Those were not exercised by the scripted task.

**Codex: replace after one interactive check.** In exec mode, replace lost no tool competence: the sandbox, approval and patch semantics live outside the replaced item, and the Shepherd run edited through `apply_patch` with no stalls. Replace also removes base instructions that contradict Shepherd (discouraging permission requests, "do not run tests unless asked"). What remains unverified is the interactive path: the `commentary`/`final` channel behavior in the TUI, and an escalation that needs `require_escalated` approval or meets an auto review rejection. None of the exec runs hit an escalation. Run one interactive Shepherd session on Codex that writes outside the writable roots before merging the Codex half; if it behaves, flip nothing, since the branch already declares replace.

The per backend map means either half can be reverted alone by setting that backend to `append`.

## Not verified

- Interactive mode on either backend; every run here was `--print` or `exec`.
- Claude permission prompts: the Claude runs allowed Bash, Edit and Read, so a prompt that would have stalled interactively could not show.
- Any Codex escalation or auto review rejection path; none occurred.
- CLAUDE.md delivery in the end to end runs: the scratch directories were untrusted, so it loaded in neither mode. Delivery under `--system-prompt` was verified only by request capture in the trusted Troupe checkout.
- Herdr and inter agent messaging modules: `HERDR_*` was unset for safety, so those paths were not exercised.
- Repeatability: one run per cell.
- `bun run compile -- shepherd` was not run as written. In this checkout `bin/shepherd` is a symlink to `~/Projects/troupe-shepherd/bin/shepherd`, the binary on `PATH`, and the compiler renames its output over that path, which would have switched every live Shepherd launch to this spike. The same `publish()` was called with a scratch `outDir` instead.
- The fake CLI's `debug prompt-input` stand-in has no separate base instructions item and ignores `model_instructions_file`, so tests cannot show the real removal; that would need a fixture built from the dump above.
