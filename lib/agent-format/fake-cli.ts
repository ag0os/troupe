/**
 * Fake `claude`, `codex` and `agy` executables for runner tests (Design §9). They
 * record what they were launched with and play a scenario chosen by
 * `FAKE_SCENARIO`; no real backend ever runs.
 *
 * Each enforces what the real CLI enforces and the runner must get right:
 * the fake Claude rejects `--print --output-format stream-json` without
 * `--verbose`, the fake Codex rejects `exec` outside a Git worktree
 * without `--skip-git-repo-check`, and the fake Antigravity (`agy`) rejects
 * unknown flags, positional arguments, empty print prompts, conflicting
 * suffixed `--model`/`--effort` pairs, `--agent <name>` when no
 * `--add-dir` carries `.agents/agents/<name>.md`, and an agent file naming a
 * tool outside its registry. It records the tools that agent would get: without
 * `tools:` in the frontmatter, only the small default set with no shell or edits.
 *
 * The fake Codex also answers `debug prompt-input`, so the canary harness
 * can be shown to fail when delivery is wrong (B-010).
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type FakeScenario =
	/** Print: one result line. Stream: a few decodable events. */
	| "ok"
	/** Partial stdout, a stderr line, exit 3. */
	| "fail"
	/** One valid stream line, one that is not JSON, then stay alive. */
	| "malformed"
	/** One valid stream line, then a truncated one with no newline. */
	| "incomplete"
	/** One valid stream line, then a valid one with no newline. */
	| "incomplete-valid"
	/** Stay alive until signalled. */
	| "hang"
	/** Stay alive and ignore SIGTERM; only SIGKILL ends it. */
	| "ignore-term"
	/** `debug prompt-input`: developer instructions land in a user message. */
	| "misdeliver"
	/** `debug prompt-input`: developer instructions replace the base ones. */
	| "replace-base";

/** One launch as the fake saw it. */
export interface FakeRecord {
	name: "claude" | "codex" | "agy";
	argv: string[];
	cwd: string;
	/** `TMPDIR` in the child's environment. */
	tmpdir: string | null;
	/** Entries of `TMPDIR` at launch, or null when it does not exist. */
	tmpdirEntries: string[] | null;
	/** Codex `model_instructions_file` as found at launch. */
	promptFile?: { path: string; mode: number; content: string };
	/** Antigravity `--add-dir` `.agents/` overlay files as found at launch. */
	overlayFiles?: Record<
		string,
		{ path: string; mode: number; content: string }
	>;
	/** Antigravity `--add-dir` `.agents/` overlay subdirectories as found at launch. */
	overlayDirs?: Record<string, { path: string; mode: number }>;
	/**
	 * Tools the Antigravity `--agent` file yields. Resolves only the format Troupe
	 * emits, a one-line `tools: [a, b]`; the fake refuses any other `tools:` form.
	 */
	agentTools?: string[];
	/** `TROUPE_*` variables in the child's environment. */
	troupeEnv: Record<string, string>;
	/** `CLAUDE_PROJECT_DIR` in the child's environment; absent when unset. */
	claudeProjectDir?: string;
	/** `CODEX_HOME` in the child's environment; absent when unset. */
	codexHome?: string;
}

function fakeSource(name: "claude" | "codex" | "agy"): string {
	return `#!${process.execPath}
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
const name = ${JSON.stringify(name)};
const argv = process.argv.slice(2);
const env = process.env;
// Ignore SIGTERM before announcing the pid, so a test never signals too early.
if (env.FAKE_SCENARIO === "ignore-term") process.on("SIGTERM", () => {});
if (env.FAKE_PID_FILE) writeFileSync(env.FAKE_PID_FILE, String(process.pid));
const tmp = env.TMPDIR ?? null;
const record = {
	name,
	argv,
	cwd: process.cwd(),
	tmpdir: tmp,
	tmpdirEntries: tmp && existsSync(tmp) ? readdirSync(tmp) : null,
	troupeEnv: Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith("TROUPE_"))),
	...(env.CLAUDE_PROJECT_DIR === undefined ? {} : { claudeProjectDir: env.CLAUDE_PROJECT_DIR }),
	...(env.CODEX_HOME === undefined ? {} : { codexHome: env.CODEX_HOME }),
};
const configs = argv.filter((_, i) => argv[i - 1] === "-c");
const promptConfig = configs.find((value) => value.startsWith("model_instructions_file="));
if (promptConfig) {
	const path = JSON.parse(promptConfig.slice("model_instructions_file=".length));
	record.promptFile = { path, mode: statSync(path).mode & 0o777, content: readFileSync(path, "utf8") };
}
const AGY_VALUE_FLAGS = new Set([
	"--add-dir",
	"--agent",
	"--conversation",
	"-r",
	"--resume",
	"--effort",
	"--hub-port",
	"--input-format",
	"--json-schema",
	"--log-file",
	"--mode",
	"--model",
	"--output-format",
	"-p",
	"--print",
	"--prompt",
	"--print-timeout",
	"--project",
	"-i",
	"--prompt-interactive",
	"--settings",
]);
const AGY_BOOL_FLAGS = new Set([
	"-c",
	"--continue",
	"--dangerously-skip-permissions",
	"--disable-slash-commands",
	"--hub",
	"--new-project",
	"--no-server",
	"--remote-agent",
	"--remote-control",
	"--sandbox",
	"--server",
]);
// What agy 1.6.1 gives an agent file that has no \`tools:\` line.
const AGY_TOOLS_WHEN_OMITTED = [
	"generate_image",
	"manage_task",
	"read_file",
	"schedule",
	"search_web",
	"send_message",
];
// Names seen accepted in \`tools:\` by agy 1.6.1; it exits 3 on an unknown one.
const AGY_TOOL_REGISTRY = new Set([
	...AGY_TOOLS_WHEN_OMITTED,
	"ask_question",
	"define_subagent",
	"edit_file",
	"invoke_subagent",
	"manage_subagents",
	"run_command",
	"run_workflow",
	"update_steps",
	"write_file",
]);
const agyState = {
	addDirs: [],
	agent: undefined,
	model: undefined,
	effort: undefined,
	outputFormat: undefined,
	printPrompt: undefined,
	hasPrint: false,
	error: undefined,
};
if (name === "agy") {
	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (token === "--") {
			if (i + 1 < argv.length) {
				agyState.error =
					"Error: unexpected argument " +
					JSON.stringify(argv[i + 1]) +
					". Prompts are read only from -p/--print, -i/--prompt-interactive, or stdin";
			}
			break;
		}
		if (!token.startsWith("-") || token === "-") {
			agyState.error =
				"Error: unexpected argument " +
				JSON.stringify(token) +
				". Prompts are read only from -p/--print, -i/--prompt-interactive, or stdin";
			break;
		}
		const eq = token.indexOf("=");
		const flag = eq === -1 ? token : token.slice(0, eq);
		if (AGY_VALUE_FLAGS.has(flag)) {
			let value;
			if (eq !== -1) {
				value = token.slice(eq + 1);
			} else if (i + 1 < argv.length) {
				value = argv[++i];
			} else {
				agyState.error = "flag needs an argument: " + flag;
				break;
			}
			if (flag === "--add-dir") agyState.addDirs.push(value);
			else if (flag === "--agent") agyState.agent = value;
			else if (flag === "--model") agyState.model = value;
			else if (flag === "--effort") agyState.effort = value;
			else if (flag === "--output-format") agyState.outputFormat = value;
			else if (flag === "-p" || flag === "--print" || flag === "--prompt") {
				agyState.hasPrint = true;
				agyState.printPrompt = value;
			}
		} else if (AGY_BOOL_FLAGS.has(flag)) {
			if (eq !== -1) {
				const raw = token.slice(eq + 1);
				if (raw !== "true" && raw !== "false") {
					agyState.error = "invalid boolean value " + JSON.stringify(raw) + " for " + flag;
					break;
				}
			}
		} else {
			agyState.error = "flags provided but not defined: " + flag;
			break;
		}
	}
	const overlayFiles = {};
	const overlayDirs = {};
	const walk = (base, dir) => {
		overlayDirs[relative(base, dir).replaceAll("\\\\", "/")] = {
			path: dir,
			mode: statSync(dir).mode & 0o777,
		};
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(base, full);
			else {
				overlayFiles[relative(base, full).replaceAll("\\\\", "/")] = {
					path: full,
					mode: statSync(full).mode & 0o777,
					content: readFileSync(full, "utf8"),
				};
			}
		}
	};
	for (const dir of agyState.addDirs) {
		const agentsDir = join(dir, ".agents");
		if (existsSync(agentsDir)) walk(dir, agentsDir);
	}
	if (Object.keys(overlayFiles).length > 0) record.overlayFiles = overlayFiles;
	if (Object.keys(overlayDirs).length > 0) record.overlayDirs = overlayDirs;
	const agentFile = overlayFiles[".agents/agents/" + agyState.agent + ".md"];
	if (agentFile) {
		const frontmatter = agentFile.content.split("\\n---\\n")[0];
		const tools = /^tools: \\[(.*)\\]$/m.exec(frontmatter);
		if (tools) {
			record.agentTools = tools[1]
				.split(",")
				.map((tool) => tool.trim().replace(/^(["'])(.*)\\1$/, "$2"))
				.filter((tool) => tool.length > 0);
		} else if (/^tools\\s*:/m.test(frontmatter)) {
			agyState.error ??= "fake agy reads only a one-line tools: [a, b] list";
		} else {
			record.agentTools = AGY_TOOLS_WHEN_OMITTED;
		}
	}
}
if (env.FAKE_RECORD) appendFileSync(env.FAKE_RECORD, JSON.stringify(record) + "\\n");

const out = (text) => Bun.write(Bun.stdout, text);
const fail = async (message, code = 1) => {
	await Bun.write(Bun.stderr, message + "\\n");
	process.exit(code);
};
const hang = () => setInterval(() => {}, 1000);

// A stand-in for \`codex debug prompt-input\`: developer_instructions become
// the first developer item, ahead of a fixed base, unless a scenario breaks it.
if (name === "codex" && argv[0] === "debug" && argv[1] === "prompt-input") {
	const scenario = env.FAKE_SCENARIO ?? "ok";
	if (scenario === "fail") await fail("backend exploded", 3);
	const config = configs.find((value) => value.startsWith("developer_instructions="));
	const developer = config ? JSON.parse(config.slice("developer_instructions=".length)) : null;
	const text = (value) => ({ type: "input_text", text: value });
	const developerItems = scenario === "replace-base" && developer !== null
		? []
		: [text("<permissions instructions>fake base</permissions instructions>")];
	const userItems = [text("<environment_context>fake</environment_context>")];
	if (developer !== null) {
		(scenario === "misdeliver" ? userItems : developerItems).unshift(text(developer));
	}
	const items = [
		{ type: "message", role: "developer", content: developerItems },
		{ type: "message", role: "user", content: userItems },
	];
	const separator = argv.indexOf("--");
	if (separator !== -1) items.push({ type: "message", role: "user", content: [text(argv[separator + 1])] });
	await out(JSON.stringify(items, null, 2) + "\\n");
	process.exit(0);
}

const outputFormat = name === "agy"
	? agyState.outputFormat
	: argv[argv.indexOf("--output-format") + 1];
const stream = name === "codex"
	? argv[0] === "exec" && argv.includes("--json")
	: name === "agy"
		? agyState.outputFormat === "stream-json"
		: argv.includes("--output-format") && outputFormat === "stream-json";
const print = name === "claude"
	? argv.includes("--print")
	: name === "codex"
		? argv[0] === "exec"
		: agyState.hasPrint;
if (name === "claude" && stream && argv.includes("--print") && !argv.includes("--verbose")) {
	await fail("Error: When using --print, --output-format=stream-json requires --verbose");
}
if (name === "codex" && argv[0] === "exec" && !argv.includes("--skip-git-repo-check")) {
	const probe = Bun.spawnSync(["git", "rev-parse", "--is-inside-work-tree"], { stderr: "ignore" });
	if (probe.exitCode !== 0) {
		await fail("Not inside a trusted directory and --skip-git-repo-check was not specified.");
	}
}
if (name === "agy") {
	if (agyState.error) {
		await fail(agyState.error);
	}
	if (agyState.hasPrint && agyState.printPrompt === "") {
		await fail("error: Error: empty prompt");
	}
	if (agyState.model !== undefined && agyState.effort !== undefined) {
		const suffix = /-(none|low|medium|high|xhigh|max)$/.exec(agyState.model);
		if (suffix && suffix[1] !== agyState.effort) {
			await fail(
				'invalid model selection (--model "' +
					agyState.model +
					'" --effort "' +
					agyState.effort +
					'"): --model ' +
					agyState.model +
					" conflicts with --effort=" +
					agyState.effort,
			);
		}
	}
	if (agyState.agent !== undefined) {
		const key = ".agents/agents/" + agyState.agent + ".md";
		if (!record.overlayFiles || !(key in record.overlayFiles)) {
			await fail('error: unknown agent "' + agyState.agent + '"');
		}
		const unknown = record.agentTools.find((tool) => !AGY_TOOL_REGISTRY.has(tool));
		if (unknown !== undefined) {
			await fail('error: unknown component: tool "' + unknown + '" not found in registry', 3);
		}
	}
}

const events = name === "claude"
	? [
		{ type: "system", subtype: "init" },
		{ type: "assistant", message: { content: [{ type: "text", text: "hello from claude" }] } },
		{ type: "result", subtype: "success" },
	]
	: name === "codex"
		? [
			{ type: "thread.started" },
			{ type: "item.completed", item: { type: "agent_message", text: "hello from codex" } },
			{ type: "turn.completed" },
		]
		: [
			{ event: "init", conversation_id: "fake-conv", init: { cwd: process.cwd() } },
			{ event: "step_update", step_update: { conversation_id: "fake-conv", step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "hello from antigravity\\n" } },
			{ event: "result", result: { conversation_id: "fake-conv", status: "SUCCESS", response: "hello from antigravity\\n" } },
		];
const line = (event) => JSON.stringify(event) + "\\n";

switch (env.FAKE_SCENARIO ?? "ok") {
	case "ok":
		if (stream) await out(events.map(line).join(""));
		else if (print) await out(name + " result\\n");
		break;
	case "fail":
		await out("partial output\\n");
		await fail("backend exploded", 3);
		break;
	case "malformed":
		await out(line(events[0]) + "this is not json\\n");
		hang();
		break;
	case "incomplete":
		await out(line(events[0]) + '{"type":"assist');
		break;
	case "incomplete-valid":
		await out(line(events[0]) + JSON.stringify(events[1]));
		break;
	case "hang":
		hang();
		break;
	case "ignore-term":
		hang();
		break;
}
`;
}

/** A child that writes its pid to its first argument, then waits to be killed. */
const SLEEPER = `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[2], String(process.pid));
setInterval(() => {}, 1000);
`;

/**
 * Write `claude`, `codex`, `agy` and `fake-sleeper` into `dir` and return it,
 * for use at the front of a test's `PATH`.
 */
export function installFakeClis(dir: string): string {
	for (const [file, source] of [
		["claude", fakeSource("claude")],
		["codex", fakeSource("codex")],
		["agy", fakeSource("agy")],
		["fake-sleeper", SLEEPER],
	] as const) {
		const path = join(dir, file);
		writeFileSync(path, source);
		chmodSync(path, 0o755);
	}
	return dir;
}

export function readRecords(file: string): FakeRecord[] {
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as FakeRecord);
}

/** Resolve once `path` exists; used to signal a child only after it started. */
export async function waitForFile(
	path: string,
	options: {
		timeoutMs?: number;
		/** Why the child never got there, e.g. its exit code and stderr. */
		diagnose?: () => string | Promise<string>;
	} = {},
) {
	const deadline = Date.now() + (options.timeoutMs ?? 10_000);
	while (!existsSync(path) || readFileSync(path, "utf8").length === 0) {
		if (Date.now() > deadline) {
			const detail = options.diagnose ? `: ${await options.diagnose()}` : "";
			throw new Error(`timed out waiting for ${path}${detail}`);
		}
		await Bun.sleep(10);
	}
	return Number(readFileSync(path, "utf8"));
}

export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
