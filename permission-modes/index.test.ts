import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { registerPermissionModes } from "./index.ts";
import { TEMP_ROOTS } from "./workspace-guard.ts";
import { getPermissionModeAccess, setPermissionModeAccess, setRecipePermissionMode } from "./mode-access.ts";

type EventHandler = (event: any, ctx: ExtensionContext) => Promise<any>;

function makeHarness(options: { selections?: string[] } = {}) {
	const commands = new Map<
		string,
		{ handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }
	>();
	const handlers = new Map<string, EventHandler[]>();
	const sentUserMessages: string[] = [];
	const notifications: Array<{ message: string; level?: string }> = [];
	const selectPrompts: string[] = [];
	const selections = [...(options.selections ?? [])];
	const tools = new Map<string, any>();

	const pi = {
		appendEntry: () => {},
		getActiveTools: () => ["read", "edit", "write", "bash"],
		on: (event: string, handler: EventHandler) => {
			handlers.set(event, [...(handlers.get(event) ?? []), handler]);
		},
		registerCommand: (
			name: string,
			options: {
				handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
			},
		) => {
			commands.set(name, options);
		},
		registerFlag: () => {},
		registerShortcut: () => {},
		registerTool: (tool: { name: string }) => {
			tools.set(tool.name, tool);
		},
		sendUserMessage: (content: string) => {
			sentUserMessages.push(content);
		},
		setActiveTools: () => {},
	} as unknown as ExtensionAPI;

	const ctx = {
		hasUI: true,
		model: { provider: "cursor", id: "composer-2-5" },
		ui: {
			notify: (message: string, level?: string) => {
				notifications.push({ message, level });
			},
			select: async (prompt: string) => {
				selectPrompts.push(prompt);
				return selections.shift();
			},
			setStatus: () => {},
			setWidget: () => {},
			setWorkingIndicator: () => {},
			theme: {
				fg: (_color: string, text: string) => text,
				strikethrough: (text: string) => text,
			},
		},
	} as unknown as ExtensionCommandContext;

	return {
		commands,
		ctx,
		handlers,
		notifications,
		pi,
		selectPrompts,
		sentUserMessages,
		tools,
	};
}

async function executeTodo(
	tool: any,
	params: Record<string, unknown>,
	ctx: ExtensionCommandContext,
) {
	return tool.execute("todo-call", params, undefined, undefined, ctx);
}

test("todo tool creates, renames, reorders, and deletes steps", async () => {
	const { ctx, pi, tools } = makeHarness();
	registerPermissionModes(pi);
	const todo = tools.get("todo");
	assert.ok(todo);

	await executeTodo(todo, { action: "create", text: "First" }, ctx);
	await executeTodo(todo, { action: "create", text: "Third" }, ctx);
	let response = await executeTodo(
		todo,
		{ action: "create", text: "Second", position: 2 },
		ctx,
	);
	assert.deepEqual(
		response.details.todos.map((item: any) => [item.step, item.text]),
		[
			[1, "First"],
			[2, "Second"],
			[3, "Third"],
		],
	);

	response = await executeTodo(
		todo,
		{ action: "rename", step: 1, text: "Updated first" },
		ctx,
	);
	assert.equal(response.details.todos[0].text, "Updated first");

	response = await executeTodo(
		todo,
		{ action: "reorder", step: 3, position: 1 },
		ctx,
	);
	assert.deepEqual(
		response.details.todos.map((item: any) => [item.step, item.text]),
		[
			[1, "Third"],
			[2, "Updated first"],
			[3, "Second"],
		],
	);

	await executeTodo(todo, { action: "toggle", step: 2 }, ctx);
	response = await executeTodo(todo, { action: "delete", step: 1 }, ctx);
	assert.deepEqual(response.details.todos, [
		{ step: 1, text: "Updated first", completed: true },
		{ step: 2, text: "Second", completed: false },
	]);
});

test("todo mutations validate action-specific parameters", async () => {
	const { ctx, pi, tools } = makeHarness();
	registerPermissionModes(pi);
	const todo = tools.get("todo");
	assert.ok(todo);

	const missingText = await executeTodo(todo, { action: "create" }, ctx);
	assert.equal(missingText.details.error, "text required");

	await executeTodo(todo, { action: "create", text: "Only step" }, ctx);
	const badPosition = await executeTodo(
		todo,
		{ action: "reorder", step: 1, position: 2 },
		ctx,
	);
	assert.equal(badPosition.details.error, "position must be between 1 and 1");

	const missingStep = await executeTodo(todo, { action: "delete" }, ctx);
	assert.equal(missingStep.details.error, "step required");
	const unknownStep = await executeTodo(
		todo,
		{ action: "rename", step: 9, text: "Missing" },
		ctx,
	);
	assert.equal(unknownStep.details.error, "step 9 not found");
});

test("ask mode is passive without forcing a plan workflow", async () => {
	const previous = process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
	delete process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
	try {
		const { commands, ctx, handlers, pi, selectPrompts } = makeHarness();
		registerPermissionModes(pi);

		assert.equal(commands.has("ask"), true);
		await commands.get("ask")?.handler("", ctx);

		const [toolCall] = handlers.get("tool_call") ?? [];
		const editResult = await toolCall?.(
			{
				toolCallId: "ask-edit",
				toolName: "edit",
				input: { path: "src/example.ts" },
			},
			ctx,
		);
		const bashResult = await toolCall?.(
			{
				toolCallId: "ask-bash",
				toolName: "bash",
				input: { command: "npm install" },
			},
			ctx,
		);
		const readResult = await toolCall?.(
			{
				toolCallId: "ask-read",
				toolName: "read",
				input: { path: "README.md" },
			},
			ctx,
		);

		assert.match(editResult.reason, /Ask mode: edit disabled/);
		assert.match(bashResult.reason, /Ask mode: read-only commands only/);
		assert.equal(readResult, undefined);
		assert.deepEqual(selectPrompts, []);

		const [beforeAgentStart] = handlers.get("before_agent_start") ?? [];
		const context = await beforeAgentStart?.({}, ctx);
		assert.match(context.message.content, /\[ASK MODE ACTIVE\]/);
		assert.match(context.message.content, /Answer the user's request directly/);
		assert.match(
			context.message.content,
			/Do not create an implementation plan/,
		);
		assert.doesNotMatch(
			context.message.content,
			/Create a detailed numbered plan/,
		);
		assert.equal(process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS, undefined);
	} finally {
		if (previous === undefined)
			delete process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
		else process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS = previous;
	}
});

for (const toolName of ["bash", "hypa_shell"]) {
	test(`default mode requires approval for Python edits via ${toolName}`, async () => {
		const { ctx, handlers, pi, selectPrompts } = makeHarness({ selections: ["Block", "Allow"] });
		registerPermissionModes(pi);
		const [handler] = handlers.get("tool_call") ?? [];
		const event = {
			toolCallId: "python-edit",
			toolName,
			input: { command: "python3 -c 'from pathlib import Path; Path(\"example.ts\").write_text(\"changed\")'" },
		};
		assert.equal((await handler(event, ctx))?.block, true);
		assert.equal(selectPrompts.length, 1);
		assert.match(selectPrompts[0], /Allow .*python3/);
		assert.equal(await handler(event, ctx), undefined, "explicit approval permits this call");
		assert.equal(selectPrompts.length, 2, "each call asks again");
		assert.equal((await handler(event, { ...ctx, hasUI: false }))?.block, true);
		assert.equal(selectPrompts.length, 2, "headless default mode fails closed");
	});

	test(`safe-looking prefixes cannot bypass default approval via ${toolName}`, async () => {
		const commands = [
			"echo ready; python3 edit.py",
			"env python3 edit.py",
			"find . -exec python3 edit.py {} ;",
			"awk 'BEGIN {system(\"python3 edit.py\")}'",
			"curl -o example.ts https://example.invalid/file",
			"git diff --no-index /dev/null package.json",
		];
		const { ctx, handlers, pi, selectPrompts } = makeHarness({ selections: commands.map(() => "Block") });
		registerPermissionModes(pi);
		const [handler] = handlers.get("tool_call") ?? [];
		for (const command of commands) {
			assert.equal((await handler({ toolCallId: "wrapped-edit", toolName, input: { command } }, ctx))?.block, true, command);
		}
		assert.equal(selectPrompts.length, commands.length);
		assert.equal(await handler({ toolCallId: "read", toolName, input: { command: "ls -la" } }, ctx), undefined);
		assert.equal(selectPrompts.length, commands.length, "simple reads do not prompt");
	});

	for (const mode of ["ask", "plan"] as const) {
		test(`${mode} blocks Python edits via ${toolName} without prompting`, async () => {
			const { commands, ctx, handlers, pi, selectPrompts } = makeHarness();
			registerPermissionModes(pi);
			await commands.get(mode)!.handler("", ctx);
			const [handler] = handlers.get("tool_call") ?? [];
			const result = await handler({ toolCallId: "python-edit", toolName, input: { command: "python3 edit.py" } }, ctx);
			assert.equal(result?.block, true);
			assert.deepEqual(selectPrompts, []);
		});
	}

	test(`auto mode permits Python edits via ${toolName} without prompting`, async () => {
		const { commands, ctx, handlers, pi, selectPrompts } = makeHarness();
		registerPermissionModes(pi);
		await commands.get("auto")!.handler("", ctx);
		const [handler] = handlers.get("tool_call") ?? [];
		assert.equal(await handler({ toolCallId: "python-edit", toolName, input: { command: "python3 edit.py" } }, ctx), undefined);
		assert.deepEqual(selectPrompts, []);
	});
}

test("auto mode approves tools without queuing continuation prompts", async () => {
	const { commands, ctx, handlers, pi, sentUserMessages } = makeHarness();

	registerPermissionModes(pi);
	assert.equal(commands.has("auto-depth"), false);
	assert.equal(commands.has("done"), false);

	await commands.get("auto")?.handler("", ctx);

	const message = {
		role: "assistant",
		content: [
			{
				type: "toolCall",
				id: "call-1",
				name: "read",
				arguments: { path: "README.md" },
			},
		],
	} as unknown as AssistantMessage;
	for (const handler of handlers.get("turn_end") ?? []) {
		await handler({ message }, ctx);
	}

	assert.deepEqual(sentUserMessages, []);
});

async function startWithPersistedMode(
	persistedMode: string,
	child: boolean,
): Promise<{ editResult: unknown; bashResult: unknown }> {
	const saved = process.env.AIO_SUBAGENT_CHILD;
	if (child) process.env.AIO_SUBAGENT_CHILD = "1";
	else delete process.env.AIO_SUBAGENT_CHILD;
	try {
		const { ctx, handlers, pi } = makeHarness();
		Object.assign(pi, { getFlag: () => "auto" });
		Object.assign(ctx, {
			hasUI: false,
			model: { provider: "anthropic", id: "claude" },
			sessionManager: {
				// A forked child inherits the parent's persisted mode entry.
				getEntries: () => [
					{
						type: "custom",
						customType: "modes",
						data: { currentMode: persistedMode },
					},
				],
			},
		});
		registerPermissionModes(pi);
		for (const handler of handlers.get("session_start") ?? []) {
			await handler({}, ctx);
		}
		const call = async (toolName: string, input: Record<string, unknown>) => {
			let result: unknown;
			for (const handler of handlers.get("tool_call") ?? []) {
				result = (await handler({ toolName, toolCallId: "c1", input }, ctx)) ?? result;
			}
			return result;
		};
		return {
			editResult: await call("edit", { path: "a.ts" }),
			bashResult: await call("bash", { command: "npm test" }),
		};
	} finally {
		if (saved === undefined) delete process.env.AIO_SUBAGENT_CHILD;
		else process.env.AIO_SUBAGENT_CHILD = saved;
	}
}

test("subagent children always run in auto, even over a persisted mode", async () => {
	for (const mode of ["plan", "ask", "default"]) {
		const { editResult, bashResult } = await startWithPersistedMode(mode, true);
		assert.equal(editResult, undefined, `${mode}: edit allowed in child`);
		assert.equal(bashResult, undefined, `${mode}: bash allowed in child`);
	}
});

test("non-child sessions still restore a persisted passive mode", async () => {
	const { editResult, bashResult } = await startWithPersistedMode("plan", false);
	assert.match(String((editResult as { reason?: string })?.reason), /Plan mode/);
	assert.match(String((bashResult as { reason?: string })?.reason), /Plan mode/);
});

test("Cursor default mode exposes bridge built-ins and routes mutations through Pi tools", async () => {
	const previous = process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
	delete process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
	try {
		const { ctx, handlers, pi } = makeHarness();
		registerPermissionModes(pi);

		const [handler] = handlers.get("before_agent_start") ?? [];
		const result = await handler?.({}, ctx);
		assert.equal(process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS, "1");
		assert.match(
			result.message.content,
			/pi__edit, pi__write, pi__apply_patch, or pi__bash/,
		);
		assert.match(result.message.content, /instead of Cursor host tools/);
	} finally {
		if (previous === undefined)
			delete process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
		else process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS = previous;
	}
});

test("default mode prompts for bridged Cursor edits", async () => {
	const previous = process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
	delete process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
	const tempDir = mkdtempSync(join(tmpdir(), "permission-edit-preview-"));
	const filePath = join(tempDir, "example.ts");
	writeFileSync(filePath, "const value = 1;\n");
	try {
		const { ctx, handlers, pi, selectPrompts } = makeHarness({
			selections: ["Allow"],
		});
		Object.assign(ctx, { cwd: tempDir });
		registerPermissionModes(pi);

		const [handler] = handlers.get("tool_call") ?? [];
		const result = await handler?.(
			{
				toolCallId: "cursor-pi-bridge-run-1-tool-1",
				toolName: "edit",
				input: {
					path: filePath,
					oldText: "const value = 1;",
					newText: "const value = 2;",
				},
			},
			ctx,
		);

		assert.equal(result, undefined);
		assert.equal(selectPrompts.length, 1);
		assert.match(selectPrompts[0], /Allow edit on .*example\.ts\?/);
		assert.match(selectPrompts[0], /- const value = 1;/);
		assert.match(selectPrompts[0], /\+ const value = 2;/);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
		if (previous === undefined)
			delete process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS;
		else process.env.PI_CURSOR_EXPOSE_BUILTIN_TOOLS = previous;
	}
});

test("default mode prompts once for all apply_patch target files", async () => {
	const tempDir = mkdtempSync(join(tmpdir(), "permission-patch-preview-"));
	const onePath = join(tempDir, "one.ts");
	const twoPath = join(tempDir, "two.ts");
	writeFileSync(onePath, "const one = 1;\n");
	try {
		const { ctx, handlers, pi, selectPrompts } = makeHarness({
			selections: ["Allow"],
		});
		Object.assign(ctx, { cwd: tempDir });
		registerPermissionModes(pi);

		const [handler] = handlers.get("tool_call") ?? [];
		const result = await handler?.(
			{
				toolCallId: "call-apply-patch",
				toolName: "apply_patch",
				input: {
					changes: [
						{
							path: onePath,
							action: "update",
							oldText: "const one = 1;",
							newText: "const one = 10;",
						},
						{ path: twoPath, action: "add", content: "export const two = 2;\n" },
					],
				},
			},
			ctx,
		);

		assert.equal(result, undefined);
		assert.equal(selectPrompts.length, 1);
		assert.match(selectPrompts[0], /Allow apply_patch on .*one\.ts.*two\.ts\?/);
		assert.match(selectPrompts[0], /--- one.ts ---/);
		assert.match(selectPrompts[0], /--- two.ts \(new file\) ---/);
		assert.match(selectPrompts[0], /\+ export const two = 2;/);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
});

test("Cursor replay mutations warn instead of showing a misleading approval prompt", async () => {
	const { ctx, handlers, notifications, pi, selectPrompts } = makeHarness();
	registerPermissionModes(pi);

	const [handler] = handlers.get("tool_call") ?? [];
	const cursorActivityResult = await handler?.(
		{
			toolCallId: "cursor-replay-1-tool-1",
			toolName: "cursor",
			input: { activityTitle: "Cursor edit" },
		},
		ctx,
	);
	const patchReplayResult = await handler?.(
		{
			toolCallId: "cursor-replay-1-tool-2",
			toolName: "apply_patch",
			input: { changes: [{ path: "src/example.ts", action: "update" }] },
		},
		ctx,
	);

	assert.equal(cursorActivityResult, undefined);
	assert.equal(patchReplayResult, undefined);
	assert.deepEqual(selectPrompts, []);
	assert.equal(notifications.length, 2);
	for (const notification of notifications) {
		assert.match(
			notification.message,
			/action already ran outside Pi's permission gate/,
		);
		assert.match(notification.message, /pi__edit, pi__write, pi__apply_patch/);
		assert.equal(notification.level, "warning");
	}
});

// ---------------------------------------------------------------------------
// Workspace guard: file mutations outside the working directory
// ---------------------------------------------------------------------------

function makeWorkspace() {
	const base = mkdtempSync(join(tmpdir(), "permission-workspace-"));
	const cwd = join(base, "repo");
	const outsideDir = join(base, "other");
	mkdirSync(join(cwd, "src"), { recursive: true });
	mkdirSync(outsideDir, { recursive: true });
	// Pi's session cwd and the process cwd (the base AIO's file tools resolve
	// relative paths against) match in real sessions; mirror that here.
	const previousCwd = process.cwd();
	process.chdir(cwd);
	return {
		base,
		cwd,
		outsideDir,
		cleanup: () => {
			process.chdir(previousCwd);
			rmSync(base, { recursive: true, force: true });
		},
	};
}

async function guardHarness(
	mode: "default" | "auto",
	selections: string[],
	cwd: string,
	alwaysAllowedRoots: readonly string[] = [],
) {
	const harness = makeHarness({ selections });
	Object.assign(harness.ctx, { cwd });
	// NOTE: os.tmpdir() is /tmp on Linux, so tests opt out of the temp-folder allowance.
	registerPermissionModes(harness.pi, process.argv, { alwaysAllowedRoots });
	if (mode === "auto") await harness.commands.get("auto")?.handler("", harness.ctx);
	const call = async (toolName: string, input: Record<string, unknown>) => {
		for (const handler of harness.handlers.get("tool_call") ?? []) {
			const result = await handler({ toolName, toolCallId: "c1", input }, harness.ctx);
			if (result?.block) return result;
		}
		return undefined;
	};
	return { ...harness, call };
}

test("auto mode: edits inside the working directory and subdirectories need no approval", async () => {
	const ws = makeWorkspace();
	try {
		const h = await guardHarness("auto", [], ws.cwd);
		assert.equal(await h.call("write", { path: "src/new/a.ts", content: "x" }), undefined);
		assert.equal(await h.call("edit", { path: join(ws.cwd, "b.ts") }), undefined);
		assert.equal(
			await h.call("apply_patch", { changes: [{ path: "src/c.ts", action: "add", content: "" }] }),
			undefined,
		);
		assert.deepEqual(h.selectPrompts, []);
	} finally {
		ws.cleanup();
	}
});

test("auto mode: an outside edit asks for manual approval; Block blocks, Allow once allows once", async () => {
	const ws = makeWorkspace();
	try {
		const target = join(ws.outsideDir, "a.ts");
		const h = await guardHarness("auto", ["Block", "Allow once"], ws.cwd);
		const blocked = await h.call("write", { path: target, content: "x" });
		assert.equal(blocked?.block, true);
		assert.match(blocked.reason, /outside the working directory/);
		assert.equal(h.selectPrompts.length, 1);
		assert.match(h.selectPrompts[0], /Outside the working directory/);

		assert.equal(await h.call("edit", { path: "../other/a.ts" }), undefined);
		assert.equal(h.selectPrompts.length, 2);
		// "Allow once" does not remember the folder.
		assert.equal((await h.call("write", { path: target, content: "y" }))?.block, true);
		assert.equal(h.selectPrompts.length, 3);
	} finally {
		ws.cleanup();
	}
});

test("auto mode: allowing the folder for the session covers later edits there until a new session", async () => {
	const ws = makeWorkspace();
	try {
		const h = await guardHarness("auto", ["Allow this folder for the session"], ws.cwd);
		assert.equal(await h.call("write", { path: join(ws.outsideDir, "a.ts"), content: "" }), undefined);
		assert.equal(await h.call("write", { path: join(ws.outsideDir, "sub", "b.ts"), content: "" }), undefined);
		assert.equal(h.selectPrompts.length, 1, "later edits under the folder are not prompted");
		// A different outside folder still asks (no selection left -> blocked).
		assert.equal((await h.call("write", { path: join(ws.base, "c.ts"), content: "" }))?.block, true);
		assert.equal(h.selectPrompts.length, 2);

		Object.assign(h.ctx, { sessionManager: { getEntries: () => [] } });
		Object.assign(h.pi, { getFlag: () => "auto" });
		for (const handler of h.handlers.get("session_start") ?? []) await handler({}, h.ctx);
		assert.equal((await h.call("write", { path: join(ws.outsideDir, "a.ts"), content: "" }))?.block, true);
		assert.equal(h.selectPrompts.length, 3, "a new session asks again");
	} finally {
		ws.cleanup();
	}
});

test("outside edits are blocked without a UI (print mode, subagent children)", async () => {
	const ws = makeWorkspace();
	try {
		const h = await guardHarness("auto", [], ws.cwd);
		Object.assign(h.ctx, { hasUI: false });
		const result = await h.call("apply_patch", {
			changes: [{ path: "src/a.ts", action: "move", movePath: join(ws.outsideDir, "a.ts") }],
		});
		assert.equal(result?.block, true);
		assert.match(result.reason, /no UI to approve it/);
		assert.equal(await h.call("edit", { path: "src/a.ts" }), undefined);
	} finally {
		ws.cleanup();
	}
});

test("temp folders are always allowed by default, even without a UI", async () => {
	const ws = makeWorkspace();
	try {
		const h = await guardHarness("auto", [], ws.cwd, TEMP_ROOTS);
		Object.assign(h.ctx, { hasUI: false });
		assert.equal(await h.call("write", { path: "/tmp/aio-guard/a.ts", content: "" }), undefined);
		assert.equal(await h.call("edit", { path: "/private/tmp/b.ts" }), undefined);
		assert.equal(h.selectPrompts.length, 0);
		assert.equal((await h.call("write", { path: "/etc/aio-guard.txt", content: "" }))?.block, true);
	} finally {
		ws.cleanup();
	}
});

test("default mode: an outside edit shows one outside-directory prompt, not two", async () => {
	const ws = makeWorkspace();
	try {
		const h = await guardHarness("default", ["Allow once", "Allow"], ws.cwd);
		assert.equal(await h.call("write", { path: join(ws.outsideDir, "a.ts"), content: "" }), undefined);
		assert.equal(h.selectPrompts.length, 1);
		assert.match(h.selectPrompts[0], /Outside the working directory/);
		// Inside edits keep the normal default-mode prompt.
		assert.equal(await h.call("write", { path: "src/a.ts", content: "" }), undefined);
		assert.equal(h.selectPrompts.length, 2);
		assert.doesNotMatch(h.selectPrompts[1], /Outside the working directory/);
	} finally {
		ws.cleanup();
	}
});

async function startWithRecipeMode(options: { argv: string[]; persisted?: string }): Promise<string | undefined> {
	const saved = process.env.AIO_SUBAGENT_CHILD;
	delete process.env.AIO_SUBAGENT_CHILD;
	setRecipePermissionMode("plan");
	try {
		const { ctx, handlers, pi } = makeHarness();
		Object.assign(pi, { getFlag: () => "default" });
		Object.assign(ctx, {
			hasUI: false,
			sessionManager: {
				getEntries: () => options.persisted
					? [{ type: "custom", customType: "modes", data: { currentMode: options.persisted } }]
					: [],
			},
		});
		registerPermissionModes(pi, options.argv);
		for (const handler of handlers.get("session_start") ?? []) await handler({}, ctx);
		return getPermissionModeAccess()?.getMode();
	} finally {
		setRecipePermissionMode(undefined);
		setPermissionModeAccess(undefined);
		if (saved === undefined) delete process.env.AIO_SUBAGENT_CHILD;
		else process.env.AIO_SUBAGENT_CHILD = saved;
	}
}

test("a recipe's permissionMode is the starting mode; an explicit flag or saved mode wins", async () => {
	assert.equal(await startWithRecipeMode({ argv: ["pi", "pi"] }), "plan");
	assert.equal(await startWithRecipeMode({ argv: ["pi", "pi", "--permission-mode", "default"] }), "default");
	assert.equal(await startWithRecipeMode({ argv: ["pi", "pi", "--permission-mode=default"] }), "default");
	assert.equal(await startWithRecipeMode({ argv: ["pi", "pi"], persisted: "ask" }), "ask");
});
