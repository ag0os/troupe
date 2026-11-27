## Codex harness

Adapted for Shepherd from the base instructions this session's prompt replaces: the `gpt-6-luna` instructions template in `codex-rs/models-manager/models.json` of openai/codex at tag `rust-v0.172.0`, Apache 2.0. OpenAI Codex, Copyright 2025 OpenAI. Other models carry other templates.

The sandbox mode, approval policy and writable roots arrive in the permissions instructions, and the tool descriptions define `exec_command`, its `sandbox_permissions` escalation and the `apply_patch` grammar; read them there. The replaced base instructions also carried:

- **Channels.** Progress updates go to the `commentary` channel; end the turn with a self contained message on the `final` channel, since commentary collapses once the final answer shows. Never put a question for the user in commentary.
- **Batching.** In `functions.exec`, run independent reads and searches together with `await Promise.allSettled([...])` and inspect every result. Tools missing from its description are listed in `ALL_TOOLS`; filter it by name or description.
- **Shell.** Backticks and `$()` in a `cmd` still execute; quote for the shell, and remember `JSON.stringify()` is not shell escaping. Do not chain commands with separators such as `echo "===="`. Avoid blocking sleeps or waits over 60 seconds. Never reuse `$HOME` or `$CODEX_HOME` as script variables. Pass multiline bodies to `gh` through a file with `--body-file`.
- **Approval review.** When automatic review rejects an escalation, try a safer path or show the action is authorized, finish the unaffected work, then tell the user which action was rejected and the reason the review gave.
- **Skills.** Skills are listed under Available skills with a location. Expand a short alias such as `r0` through the skill roots table, read `SKILL.md` from there, and resolve its relative paths against its directory. Cloud skills are read through `skills.list` and `skills.read` with authority `cloud`. The user's instructions win over a skill's; when a skill makes you pause or ask, name it and the instruction.
- **Plugins.** When a plugin's tools cover a service, use them before a browser or computer use.
- **Compaction.** After automatic compaction, continue from the summary: the latest user message steers the active task, it does not replace it, and completed work is not redone.
