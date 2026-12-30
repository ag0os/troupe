import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spec as fixtureSpec } from "./adapters/test-fixtures";
import { parseCli } from "./cli";
import { installFakeClis, readRecords } from "./fake-cli";
import { type AgentExtension, executeAgent, previewAgent } from "./run";
import { AGENT_MODES, type AgentSpec } from "./types";

let root: string;
let workspace: string;
let bin: string;
let recordFile: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "agent-contract-")));
	workspace = join(root, "workspace");
	bin = join(root, "bin");
	mkdirSync(workspace);
	mkdirSync(bin);
	installFakeClis(bin);
	recordFile = join(root, "records.jsonl");
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

async function preview(
	spec: AgentSpec,
	argv: string[],
	extension: AgentExtension,
) {
	const parsed = parseCli(spec, ["--show-prompt", ...argv], { cwd: workspace });
	if (parsed.kind !== "run") throw new Error("expected a run outcome");
	const output = { stdout: "", stderr: "" };
	const code = await previewAgent(spec, extension, parsed.invocation, {
		stdout: (text) => {
			output.stdout += text;
		},
		stderr: (text) => {
			output.stderr += text;
		},
		isDirectory: () => true,
		runCommand: async () => ({ exitCode: 1, stdout: "", stderr: "" }),
	});
	return { code, ...output };
}

function previewArgv(output: string): string[] {
	return JSON.parse(output.split("\n").at(-2) ?? "[]") as string[];
}

async function execute(
	spec: AgentSpec,
	argv: string[],
	extension: AgentExtension,
	options: {
		interpolatedEnv?: Record<string, string>;
		env?: Record<string, string>;
	} = {},
) {
	const parsed = parseCli(spec, argv, { cwd: workspace });
	if (parsed.kind !== "run") throw new Error("expected a run outcome");
	let stderr = "";
	const code = await executeAgent(spec, extension, parsed.invocation, {
		stdout: () => {},
		stderr: (text) => {
			stderr += text;
		},
		isDirectory: (path) => existsSync(path) || "missing",
		env: {
			PATH: `${bin}:${process.env.PATH}`,
			FAKE_RECORD: recordFile,
			...options.env,
		},
		interpolate: async () => ({
			mcp: {},
			env: options.interpolatedEnv ?? {},
		}),
	});
	return { code, stderr };
}

describe("contract 1b: PrepareContext.passthrough", () => {
	test("prepare receives a frozen copy and the adapter receives the original tail", async () => {
		const tail = ["--resume", "thread", "--", "untouched"];
		let seen: readonly string[] | undefined;
		const result = await preview(fixtureSpec(), ["--", ...tail], {
			prepare(ctx) {
				seen = ctx.passthrough;
				expect(Object.isFrozen(ctx.passthrough)).toBe(true);
				expect(() => (ctx.passthrough as string[]).push("changed")).toThrow(
					TypeError,
				);
				return {};
			},
		});
		expect(result.code).toBe(0);
		expect(seen).toEqual(tail);
		for (const token of tail)
			expect(previewArgv(result.stdout)).toContain(token);
		expect(previewArgv(result.stdout).slice(-tail.length)).toEqual(tail);
	});
});

describe("contract 1c: PrepareResult.sessionName", () => {
	test("interactive Claude receives the name exactly once", async () => {
		const result = await preview(fixtureSpec(), [], {
			prepare: () => ({ sessionName: "shepherd-1005" }),
		});
		expect(result.code).toBe(0);
		const argv = previewArgv(result.stdout);
		expect(argv.filter((token) => token === "-n")).toHaveLength(1);
		expect(argv.slice(argv.indexOf("-n"), argv.indexOf("-n") + 2)).toEqual([
			"-n",
			"shepherd-1005",
		]);
	});

	test("execute passes the prepared name to Claude", async () => {
		const result = await execute(fixtureSpec(), [], {
			prepare: () => ({ sessionName: "shepherd-1005" }),
		});
		expect(result).toEqual({ code: 0, stderr: "" });
		const argv = readRecords(recordFile)[0]?.argv ?? [];
		expect(argv.filter((token) => token === "-n")).toHaveLength(1);
		expect(argv.slice(argv.indexOf("-n"), argv.indexOf("-n") + 2)).toEqual([
			"-n",
			"shepherd-1005",
		]);
	});

	test("Codex, print mode and unknown result fields fail preparation", async () => {
		const codex = await preview(fixtureSpec(), ["--backend", "codex"], {
			prepare: () => ({ sessionName: "wrong-backend" }),
		});
		expect(codex.code).toBe(1);
		expect(codex.stderr).toContain("interactive Claude");

		const print = await preview(fixtureSpec(), ["--print"], {
			prepare: () => ({ sessionName: "wrong-mode" }),
		});
		expect(print.code).toBe(1);
		expect(print.stderr).toContain("interactive Claude");

		const strict = await preview(fixtureSpec(), [], {
			prepare: () => ({ unsupported: true }) as never,
		});
		expect(strict.code).toBe(1);
		expect(strict.stderr).toContain("Unrecognized key");
	});
});

describe("contract 1d: PrepareResult.model", () => {
	test("flag, prepared and declared models have the required precedence", async () => {
		const declared = fixtureSpec({
			model: { claude: "declared-claude", codex: "declared-codex" },
		});
		const flagged = parseCli(declared, ["--model", "from-flag"], {
			cwd: workspace,
		});
		const defaulted = parseCli(declared, [], { cwd: workspace });
		expect(flagged.kind === "run" && flagged.invocation.modelFromFlag).toBe(
			true,
		);
		expect(defaulted.kind === "run" && defaulted.invocation.modelFromFlag).toBe(
			false,
		);
		const cases: [string[], AgentExtension, string, boolean][] = [
			[
				["--model", "from-flag"],
				{ prepare: () => ({ model: "from-prepare" }) },
				"from-flag",
				true,
			],
			[
				[],
				{ prepare: () => ({ model: "from-prepare" }) },
				"from-prepare",
				false,
			],
			[[], { prepare: () => ({}) }, "declared-claude", false],
		];
		for (const [argv, extension, expected, fromFlag] of cases) {
			let seen: boolean | undefined;
			const prepare = extension.prepare;
			const result = await preview(declared, argv, {
				prepare(ctx) {
					seen = ctx.modelFromFlag;
					return prepare?.(ctx) ?? {};
				},
			});
			expect(result.code).toBe(0);
			expect(seen).toBe(fromFlag);
			const values = previewArgv(result.stdout).flatMap((token, index, all) =>
				token === "--model" ? [all[index + 1]] : [],
			);
			expect(values).toEqual([expected]);
		}

		const codex = await preview(declared, ["--backend", "codex"], {
			prepare: () => ({ model: "prepared-codex" }),
		});
		expect(previewArgv(codex.stdout)).toContain("prepared-codex");
		expect(previewArgv(codex.stdout)).not.toContain("declared-codex");
	});

	test("execute passes prepared models to both adapters and a flag still wins", async () => {
		for (const backend of ["claude", "codex"] as const) {
			const backendArgs = backend === "codex" ? ["--backend", "codex"] : [];
			const prepared = await execute(fixtureSpec(), backendArgs, {
				prepare: () => ({ model: "from-prepare" }),
			});
			expect(prepared).toEqual({ code: 0, stderr: "" });
			const preparedArgv = readRecords(recordFile).at(-1)?.argv ?? [];
			const modelFlag = backend === "claude" ? "--model" : "-m";
			expect(preparedArgv[preparedArgv.indexOf(modelFlag) + 1]).toBe(
				"from-prepare",
			);

			const flagged = await execute(
				fixtureSpec(),
				[...backendArgs, "--model", "from-flag"],
				{ prepare: () => ({ model: "from-prepare" }) },
			);
			expect(flagged).toEqual({ code: 0, stderr: "" });
			const flaggedArgv = readRecords(recordFile).at(-1)?.argv ?? [];
			expect(flaggedArgv[flaggedArgv.indexOf(modelFlag) + 1]).toBe("from-flag");
			expect(flaggedArgv).not.toContain("from-prepare");
		}
	});
});

describe("contract 1e: PrepareResult.effort", () => {
	test("prepared effort replaces the declaration on both adapters", async () => {
		const declared = fixtureSpec({
			effort: { claude: "low", codex: "minimal" },
		});
		const claude = await preview(declared, [], {
			prepare: () => ({ effort: "high" }),
		});
		expect(previewArgv(claude.stdout)).toContain("--effort");
		expect(previewArgv(claude.stdout)).toContain("high");
		expect(previewArgv(claude.stdout)).not.toContain("low");

		const codex = await preview(declared, ["--backend", "codex"], {
			prepare: () => ({ effort: "xhigh" }),
		});
		expect(previewArgv(codex.stdout)).toContain(
			'model_reasoning_effort="xhigh"',
		);
		expect(previewArgv(codex.stdout).join(" ")).not.toContain("minimal");
	});

	test("execute passes prepared effort to both adapters", async () => {
		for (const backend of ["claude", "codex"] as const) {
			const argv = backend === "codex" ? ["--backend", "codex"] : [];
			const result = await execute(fixtureSpec(), argv, {
				prepare: () => ({ effort: "high" }),
			});
			expect(result).toEqual({ code: 0, stderr: "" });
			const recorded = readRecords(recordFile).at(-1)?.argv ?? [];
			if (backend === "claude") {
				expect(recorded[recorded.indexOf("--effort") + 1]).toBe("high");
			} else {
				expect(recorded).toContain('model_reasoning_effort="high"');
			}
		}
	});

	test("effort accepts lowercase letters only", async () => {
		for (const effort of ["", "very-high", "HIGH", "high2"]) {
			const result = await preview(fixtureSpec(), [], {
				prepare: () => ({ effort }),
			});
			expect(result.code).toBe(1);
			expect(result.stderr).toContain("Invalid string");
		}
	});
});

describe("contract 1f: PrepareResult.codexHome", () => {
	test("Codex receives the absolute home in its environment, not argv", async () => {
		const home = join(root, "codex-home");
		const result = await execute(
			fixtureSpec(),
			["--backend", "codex"],
			{ prepare: () => ({ codexHome: home }) },
			{ env: { TROUPE_KEEP: "yes" } },
		);
		expect(result).toEqual({ code: 0, stderr: "" });
		const [record] = readRecords(recordFile);
		expect(record?.codexHome).toBe(home);
		expect(record?.argv).not.toContain(home);
		expect(record?.troupeEnv).toEqual({ TROUPE_KEEP: "yes" });
	});

	test("later runner environment layers retain precedence", async () => {
		const result = await execute(
			fixtureSpec(),
			["--backend", "codex"],
			{ prepare: () => ({ codexHome: join(root, "prepared-home") }) },
			{ interpolatedEnv: { CODEX_HOME: join(root, "interpolated-home") } },
		);
		expect(result.code).toBe(0);
		expect(readRecords(recordFile)[0]?.codexHome).toBe(
			join(root, "interpolated-home"),
		);
	});

	test("Claude and relative paths fail, while preview exposes no argv value", async () => {
		const claude = await preview(fixtureSpec(), [], {
			prepare: () => ({ codexHome: join(root, "wrong-backend") }),
		});
		expect(claude.code).toBe(1);
		expect(claude.stderr).toContain("only for Codex");

		const relative = await preview(fixtureSpec(), ["--backend", "codex"], {
			prepare: () => ({ codexHome: "relative/home" }),
		});
		expect(relative.code).toBe(1);
		expect(relative.stderr).toContain("absolute path");

		const home = join(root, "preview-home");
		const valid = await preview(fixtureSpec(), ["--backend", "codex"], {
			prepare: () => ({ codexHome: home }),
		});
		expect(valid.code).toBe(0);
		expect(valid.stdout).not.toContain(home);
	});
});

describe("contract 1g: PrepareResult.claudeSettings", () => {
	const hook = {
		type: "command",
		command: "'/abs/tool' notice 1 2>/dev/null || true",
		timeout: 3,
		onFailure: "continue",
	};
	const hooks = {
		PostToolBatch: [{ hooks: [hook] }],
		UserPromptSubmit: [{ hooks: [hook] }],
		SessionStart: [{ matcher: "resume|compact", hooks: [hook, hook] }],
		PreCompact: [{ hooks: [hook] }],
	};
	const claudeSettings = {
		autoCompactWindow: 700000,
		precomputeCompactionEnabled: false,
		idleCompaction: false,
		hooks,
	};
	const declared = (settings: Record<string, unknown>) =>
		fixtureSpec({ native: { claude: { settings } } });

	/** The one `--settings` value of an argv, exactly as written. */
	function settingsText(argv: string[]): string | undefined {
		const values = argv.flatMap((token, index) =>
			token === "--settings" ? [argv[index + 1] ?? ""] : [],
		);
		expect(values.length).toBeLessThanOrEqual(1);
		return values[0];
	}

	test("a launch passes the settings, hooks unchanged, in every mode", async () => {
		for (const mode of AGENT_MODES) {
			const result = await execute(fixtureSpec({ mode }), [], {
				prepare: () => ({ claudeSettings }),
			});
			expect(result.code).toBe(0);
			const recorded = readRecords(recordFile).at(-1)?.argv ?? [];
			expect(JSON.parse(settingsText(recorded) ?? "null")).toEqual(
				claudeSettings,
			);
		}
	});

	test("preview shows the exact value a launch passes", async () => {
		const agent = declared({ showThinking: true });
		const extension: AgentExtension = {
			prepare: () => ({
				claudeSettings,
				extraAllowRules: { rules: ["Read(//a/**)"] },
			}),
		};
		const shown = await preview(agent, [], extension);
		expect(shown.code).toBe(0);
		expect(await execute(agent, [], extension)).toEqual({
			code: 0,
			stderr: "",
		});
		const launched = settingsText(readRecords(recordFile).at(-1)?.argv ?? []);
		expect(launched).toContain("PostToolBatch");
		expect(settingsText(previewArgv(shown.stdout))).toBe(launched as string);
	});

	test("a prepared key replaces the declared one and leaves the others", async () => {
		const agent = declared({ autoCompactWindow: 500000, showThinking: true });
		const result = await preview(agent, [], {
			prepare: () => ({ claudeSettings: { autoCompactWindow: 700000 } }),
		});
		expect(result.code).toBe(0);
		expect(
			JSON.parse(settingsText(previewArgv(result.stdout)) ?? "null"),
		).toEqual({ autoCompactWindow: 700000, showThinking: true });
		expect(agent.native?.claude?.settings).toEqual({
			autoCompactWindow: 500000,
			showThinking: true,
		});
	});

	test("a prepared key set to undefined leaves the declared one", async () => {
		const result = await preview(declared({ autoCompactWindow: 500000 }), [], {
			prepare: () => ({
				claudeSettings: {
					idleCompaction: false,
					autoCompactWindow: undefined,
				},
			}),
		});
		expect(result.code).toBe(0);
		expect(
			JSON.parse(settingsText(previewArgv(result.stdout)) ?? "null"),
		).toEqual({ autoCompactWindow: 500000, idleCompaction: false });
	});

	test("a handler field set to undefined is left out, in preview and launch alike", async () => {
		const extension: AgentExtension = {
			prepare: () => ({
				claudeSettings: {
					hooks: { Stop: [{ hooks: [{ ...hook, timeout: undefined }] }] },
				},
			}),
		};
		const shown = await preview(fixtureSpec(), [], extension);
		expect(shown.code).toBe(0);
		expect(await execute(fixtureSpec(), [], extension)).toEqual({
			code: 0,
			stderr: "",
		});
		const launched = settingsText(readRecords(recordFile).at(-1)?.argv ?? []);
		const { type, command, onFailure } = hook;
		expect(launched).toBe(
			JSON.stringify({
				hooks: { Stop: [{ hooks: [{ type, command, onFailure }] }] },
			}),
		);
		expect(settingsText(previewArgv(shown.stdout))).toBe(launched as string);
	});

	test("only a plain object is settings, on every backend", async () => {
		const agent = fixtureSpec({ backends: ["claude", "codex", "antigravity"] });
		for (const backend of agent.backends) {
			for (const value of [
				Promise.resolve(claudeSettings),
				new Map([["idleCompaction", false]]),
				new Set(["idleCompaction"]),
				new Date(0),
				new (class {})(),
			]) {
				const result = await execute(agent, ["--backend", backend], {
					prepare: () => ({ claudeSettings: value }) as never,
				});
				expect(result.code).toBe(1);
				expect(result.stderr).toContain("invalid result: claudeSettings: ");
			}
		}
		expect(readRecords(recordFile)).toEqual([]);
	});

	test("hooks that are not a plain object are refused", async () => {
		for (const value of [
			new Map(Object.entries(hooks)),
			Promise.resolve(hooks),
		]) {
			const result = await execute(fixtureSpec(), [], {
				prepare: () => ({ claudeSettings: { hooks: value } }) as never,
			});
			expect(result.code).toBe(1);
			expect(result.stderr).toContain(
				"invalid result: claudeSettings.hooks: expected a plain object",
			);
		}
		expect(readRecords(recordFile)).toEqual([]);
	});

	test("settings without a prototype are plain", async () => {
		const settings = Object.assign(Object.create(null), {
			idleCompaction: false,
		});
		const result = await execute(fixtureSpec(), [], {
			prepare: () => ({ claudeSettings: settings }),
		});
		expect(result).toEqual({ code: 0, stderr: "" });
		expect(settingsText(readRecords(recordFile).at(-1)?.argv ?? [])).toBe(
			'{"idleCompaction":false}',
		);
	});

	test("without prepared settings the argv is unchanged, empty ones included", async () => {
		for (const agent of [
			fixtureSpec(),
			declared({ autoCompactWindow: 500000 }),
		]) {
			const plain = await preview(agent, [], {});
			expect(plain.code).toBe(0);
			for (const settings of [{}, { autoCompactWindow: undefined }]) {
				const empty = await preview(agent, [], {
					prepare: () => ({ claudeSettings: settings }),
				});
				expect(empty).toEqual(plain);
			}
		}
	});

	test("a declaration still may not carry hooks when prepare returns some", async () => {
		const result = await preview(declared({ hooks }), [], {
			prepare: () => ({ claudeSettings }),
		});
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain(
			"native.claude.settings.hooks: lifecycle hooks are not supported in agent declarations",
		);
	});

	test("permissions compose the same with and without prepared settings", async () => {
		const agent = declared({
			permissions: {
				allow: ["Edit"],
				deny: ["Bash"],
				additionalDirectories: ["/declared"],
			},
		});
		const extraAllowRules = {
			rules: ["Read(//a/**)"],
			additionalDirectories: ["/prepared"],
		};
		const permissionsOf = async (extension: AgentExtension) => {
			const result = await preview(agent, [], extension);
			expect(result.code).toBe(0);
			return JSON.parse(settingsText(previewArgv(result.stdout)) ?? "null")
				.permissions;
		};
		const expected = {
			allow: ["Edit", "Read(//a/**)"],
			deny: ["Bash"],
			additionalDirectories: ["/declared", "/prepared"],
		};
		expect(
			await permissionsOf({ prepare: () => ({ extraAllowRules }) }),
		).toEqual(expected);
		expect(
			await permissionsOf({
				prepare: () => ({ extraAllowRules, claudeSettings }),
			}),
		).toEqual(expected);
	});

	test("settings outside the list are refused, permissions and command settings among them", async () => {
		for (const [key, value] of Object.entries({
			permissions: { allow: ["Bash"], deny: [] },
			sandbox: { enabled: false },
			env: { A: "1" },
			enableAllProjectMcpServers: true,
			disableAllHooks: false,
			statusLine: { type: "command", command: "x" },
			apiKeyHelper: "x",
		})) {
			const result = await execute(fixtureSpec(), [], {
				prepare: () => ({ claudeSettings: { [key]: value } }) as never,
			});
			expect(result.code).toBe(1);
			expect(result.stderr).toContain("prepare returned an invalid result");
			expect(result.stderr).toContain(`Unrecognized key: "${key}"`);
		}
		expect(readRecords(recordFile)).toEqual([]);
	});

	test("hook events that can approve a tool call are refused", async () => {
		for (const event of ["PreToolUse", "PermissionRequest"]) {
			for (const groups of [[{ hooks: [hook] }], [], 5]) {
				const result = await execute(fixtureSpec(), [], {
					prepare: () =>
						({ claudeSettings: { hooks: { [event]: groups } } }) as never,
				});
				expect(result.code).toBe(1);
				expect(result.stderr).toContain(`claudeSettings.hooks.${event}`);
				expect(result.stderr).toContain("extraAllowRules");
			}
		}
		expect(readRecords(recordFile)).toEqual([]);
	});

	test("an event name has the shape of one", async () => {
		for (const event of [
			"pretooluse",
			"PreToolUse ",
			"",
			"constructor",
			"__proto__",
		]) {
			const result = await execute(fixtureSpec(), [], {
				prepare: () => ({
					claudeSettings: {
						// A computed key makes even `__proto__` an own property.
						hooks: { [event]: [{ hooks: [hook] }] },
					},
				}),
			});
			expect(result.code).toBe(1);
			expect(result.stderr).toContain(
				`invalid result: claudeSettings.hooks.${event}: expected an event name`,
			);
		}
		expect(readRecords(recordFile)).toEqual([]);

		// Any other name is Claude Code's to judge; there is no list of events.
		const names = { PostToolBatch: [], Elicitation: [], NotYetKnown: [] };
		const accepted = await execute(fixtureSpec(), [], {
			prepare: () => ({ claudeSettings: { hooks: names } }),
		});
		expect(accepted).toEqual({ code: 0, stderr: "" });
		expect(settingsText(readRecords(recordFile).at(-1)?.argv ?? [])).toBe(
			JSON.stringify({ hooks: names }),
		);
	});

	test("a command handler needs a command string and a numeric timeout", async () => {
		const cases: [string, Record<string, unknown>][] = [
			["command", {}],
			["command", { command: 42 }],
			["command", { command: "" }],
			["command", { command: undefined }],
			["timeout", { command: "x", timeout: "3" }],
		];
		for (const [field, fields] of cases) {
			const result = await execute(fixtureSpec(), [], {
				prepare: () => ({
					claudeSettings: {
						hooks: { Stop: [{ hooks: [{ type: "command", ...fields }] }] },
					},
				}),
			});
			expect(result.code).toBe(1);
			expect(result.stderr).toContain(
				`invalid result: claudeSettings.hooks.Stop.0.hooks.0.${field}: `,
			);
		}
		expect(readRecords(recordFile)).toEqual([]);
	});

	test("other handler types and fields are passed unchecked", async () => {
		const settings = {
			hooks: {
				Stop: [
					{
						hooks: [
							{ type: "http", url: "http://localhost/", timeout: "later" },
							{
								type: "command",
								command: "x",
								onFailure: "anything",
								async: true,
							},
						],
					},
				],
			},
		};
		const result = await execute(fixtureSpec(), [], {
			prepare: () => ({ claudeSettings: settings }),
		});
		expect(result).toEqual({ code: 0, stderr: "" });
		expect(settingsText(readRecords(recordFile).at(-1)?.argv ?? [])).toBe(
			JSON.stringify(settings),
		);
	});

	test("a malformed value names its field and launches nothing", async () => {
		const cases: [string, unknown][] = [
			["claudeSettings", 5],
			["claudeSettings.autoCompactWindow", { autoCompactWindow: "700000" }],
			["claudeSettings.autoCompactWindow", { autoCompactWindow: 0.5 }],
			["claudeSettings.autoCompactWindow", { autoCompactWindow: 0 }],
			["claudeSettings.autoCompactWindow", { autoCompactWindow: -1 }],
			["claudeSettings.idleCompaction", { idleCompaction: "off" }],
			[
				"claudeSettings.precomputeCompactionEnabled",
				{ precomputeCompactionEnabled: 0 },
			],
			["claudeSettings.hooks", { hooks: null }],
			["claudeSettings.hooks.Stop", { hooks: { Stop: { hooks: [hook] } } }],
			["claudeSettings.hooks.Stop.0.hooks", { hooks: { Stop: [{}] } }],
			[
				"claudeSettings.hooks.Stop.0",
				{ hooks: { Stop: [{ matchers: "x", hooks: [hook] }] } },
			],
			[
				"claudeSettings.hooks.Stop.0.hooks.0.type",
				{ hooks: { Stop: [{ hooks: [{ type: "" }] }] } },
			],
			[
				"claudeSettings.hooks.Stop.0.hooks.0.type",
				{ hooks: { Stop: [{ hooks: [{ command: "x" }] }] } },
			],
			[
				"claudeSettings.hooks.Stop.0.hooks.0.command",
				{ hooks: { Stop: [{ hooks: [{ type: "command", command() {} }] }] } },
			],
		];
		for (const [field, value] of cases) {
			const result = await execute(fixtureSpec(), [], {
				prepare: () => ({ claudeSettings: value }) as never,
			});
			expect(result.code).toBe(1);
			expect(result.stderr).toContain(`invalid result: ${field}: `);
		}
		expect(readRecords(recordFile)).toEqual([]);
	});

	test("other backends refuse nonempty settings and accept an empty object", async () => {
		const agent = fixtureSpec({ backends: ["claude", "codex", "antigravity"] });
		for (const backend of ["codex", "antigravity"]) {
			const extension: AgentExtension = {
				prepare: () => ({ claudeSettings: { idleCompaction: false } }),
			};
			// The hint is the runner's own: it refuses before the adapter would.
			const refusal = `not emulated on ${backend}; return them only when ctx.backend === "claude"`;
			const shown = await preview(agent, ["--backend", backend], extension);
			expect(shown.code).toBe(1);
			expect(shown.stdout).toBe("");
			expect(shown.stderr).toContain(refusal);
			const launched = await execute(agent, ["--backend", backend], extension);
			expect(launched.code).toBe(1);
			expect(launched.stderr).toContain(refusal);

			const empty = await preview(agent, ["--backend", backend], {
				prepare: () => ({ claudeSettings: {} }),
			});
			expect(empty.code).toBe(0);
		}
		expect(readRecords(recordFile)).toEqual([]);
	});
});

describe("contract 1h: PrepareResult shapes", () => {
	const exit = { message: "stop\n", code: 3, stream: "stderr" as const };

	test("an exit the data shape cannot see leaves a data result valid", async () => {
		const hidden = (value: unknown) =>
			Object.defineProperty({ model: "m" }, "exit", { value });
		for (const returned of [
			new (class {
				model = "m";
				exit() {}
			})(),
			new (class {
				model = "m";
				get exit() {
					return undefined;
				}
			})(),
			hidden(undefined),
			hidden(exit),
		]) {
			const result = await execute(fixtureSpec(), [], {
				prepare: () => returned as never,
			});
			expect(result).toEqual({ code: 0, stderr: "" });
			const argv = readRecords(recordFile).at(-1)?.argv ?? [];
			expect(argv[argv.indexOf("--model") + 1]).toBe("m");
		}
		expect(readRecords(recordFile)).toHaveLength(4);
	});

	test("a malformed exit is named by its field", async () => {
		const result = await execute(fixtureSpec(), [], {
			prepare: () => ({ exit: { ...exit, code: 256 } }),
		});
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("invalid result: exit.code: ");
		expect(readRecords(recordFile)).toEqual([]);
	});

	test("an exit beside data is refused", async () => {
		for (const returned of [
			{ exit, model: "m" },
			{ exit: undefined, model: "m" },
		]) {
			const result = await execute(fixtureSpec(), [], {
				prepare: () => returned as never,
			});
			expect(result.code).toBe(1);
			expect(result.stderr).toContain("prepare returned an invalid result");
		}
		expect(readRecords(recordFile)).toEqual([]);
	});
});
