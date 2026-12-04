import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import { FRAME_CAPABILITY_EVENT, contributedFrameMetadata } from "../frame/protocol.ts";
import {
	BACKGROUND_EXIT_MESSAGE,
	BACKGROUND_OUTPUT_ENTRY,
	BACKGROUND_STATUS_KEY,
	BACKGROUND_TOOL,
	registerBackground,
} from "./index.ts";

const isWindows = process.platform === "win32";

function harness(options: { frame?: boolean; selections?: string[] } = {}) {
	const handlers = new Map<string, Array<(event: any, ctx: any) => any>>();
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const messageRenderers = new Map<string, any>();
	const entryRenderers = new Map<string, any>();
	const sent: Array<{ message: any; options: any }> = [];
	const entries: Array<{ customType: string; data: any }> = [];
	const notices: string[] = [];
	const statuses = new Map<string, string | undefined>();
	const selections = [...(options.selections ?? [])];
	const events = new EventEmitter();
	if (options.frame) {
		events.on(FRAME_CAPABILITY_EVENT, (capability: { supported: boolean }) => {
			capability.supported = true;
		});
	}
	const pi = {
		events,
		on: (name: string, handler: any) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
		registerTool: (tool: any) => tools.set(tool.name, tool),
		registerCommand: (name: string, command: any) => commands.set(name, command),
		registerMessageRenderer: (type: string, renderer: any) => messageRenderers.set(type, renderer),
		registerEntryRenderer: (type: string, renderer: any) => entryRenderers.set(type, renderer),
		sendMessage: (message: any, sendOptions: any) => sent.push({ message, options: sendOptions }),
		appendEntry: (customType: string, data: any) => entries.push({ customType, data }),
	} as unknown as ExtensionAPI;
	const theme = { fg: (_role: string, text: string) => text, bold: (text: string) => text };
	const ctx = {
		cwd: process.cwd(),
		mode: "tui",
		hasUI: true,
		ui: {
			theme,
			notify: (text: string) => notices.push(text),
			setStatus: (key: string, text: string | undefined) => statuses.set(key, text),
			select: async () => selections.shift(),
		},
	} as unknown as ExtensionContext;
	registerBackground(pi, { startSettleMs: 150, manager: { killGraceMs: 300, exitDrainMs: 50 } });
	const fire = async (name: string) => {
		for (const handler of handlers.get(name) ?? []) await handler({ type: name }, ctx);
	};
	const run = (params: Record<string, unknown>) => tools.get(BACKGROUND_TOOL).execute("call", params, undefined, undefined, ctx);
	const text = (result: any) => result.content[0].text as string;
	const until = async (check: () => boolean, ms = 3000) => {
		const end = Date.now() + ms;
		while (!check()) {
			if (Date.now() > end) throw new Error("timed out waiting");
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	};
	return { tools, commands, messageRenderers, entryRenderers, sent, entries, notices, statuses, ctx, theme, fire, run, text, until };
}

test("subagent children register nothing", () => {
	const previous = process.env.AIO_SUBAGENT_CHILD;
	process.env.AIO_SUBAGENT_CHILD = "1";
	try {
		const h = harness();
		assert.equal(h.tools.size, 0);
		assert.equal(h.commands.size, 0);
	} finally {
		if (previous === undefined) delete process.env.AIO_SUBAGENT_CHILD;
		else process.env.AIO_SUBAGENT_CHILD = previous;
	}
});

test("a command that ends during the settle window reports in the tool result", { skip: isWindows }, async (t) => {
	const h = harness();
	t.after(() => h.fire("session_shutdown"));
	const result = await h.run({ action: "start", command: "echo quick" });
	assert.match(h.text(result), /bg-1 exited 0/);
	assert.match(h.text(result), /quick/);
	await assert.rejects(h.run({ action: "start", command: "echo broken; exit 4" }), /exited 4[\s\S]*broken/);
	assert.equal(h.sent.length, 0, "no exit message for results the tool already returned");
});

test("a long task runs in the background and its exit wakes the agent", { skip: isWindows }, async (t) => {
	const h = harness();
	t.after(() => h.fire("session_shutdown"));
	await h.fire("session_start");
	const result = await h.run({ action: "start", command: "echo begin; sleep 0.4; echo finished" });
	assert.match(h.text(result), /Started bg-1 \(pid \d+\)/);
	assert.match(h.text(result), /begin/);
	assert.equal(h.statuses.get(BACKGROUND_STATUS_KEY), "⚙ 1 bg");
	assert.match(h.text(await h.run({ action: "list" })), /bg-1 · running/);

	await h.until(() => h.sent.length === 1);
	const [{ message, options }] = h.sent;
	assert.equal(message.customType, BACKGROUND_EXIT_MESSAGE);
	assert.match(message.content, /bg-1 exited 0/);
	assert.match(message.content, /finished/);
	const tail = message.content.split("Output tail:\n")[1] ?? "";
	assert.doesNotMatch(tail, /begin/, "output already read is not repeated");
	assert.deepEqual(options, { deliverAs: "steer", triggerTurn: true });
	assert.equal(h.statuses.get(BACKGROUND_STATUS_KEY), undefined);

	const renderer = h.messageRenderers.get(BACKGROUND_EXIT_MESSAGE);
	for (const expanded of [false, true]) {
		const rows: string[] = renderer(message, { expanded, outputPad: 0 }, h.theme).render(24);
		assert.ok(rows.length >= 2);
		for (const row of rows) assert.ok(visibleWidth(row) <= 24, row);
	}
});

test("output wait returns the exit without a second message", { skip: isWindows }, async (t) => {
	const h = harness();
	t.after(() => h.fire("session_shutdown"));
	await h.run({ action: "start", command: "sleep 0.3; echo waited" });
	const result = await h.run({ action: "output", id: "bg-1", wait: 5 });
	assert.match(h.text(result), /bg-1 · exited 0/);
	assert.match(h.text(result), /waited/);
	assert.match(h.text(await h.run({ action: "output", id: "bg-1" })), /\(no new output\)/);
	assert.match(h.text(await h.run({ action: "output", id: "bg-1", all: true })), /waited/);
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal(h.sent.length, 0);
	await assert.rejects(h.run({ action: "output", id: "bg-9" }), /No background task "bg-9"/);
	await assert.rejects(h.run({ action: "output" }), /needs an id/);
});

test("an agent stop reports in the result and sends no message", { skip: isWindows }, async (t) => {
	const h = harness();
	t.after(() => h.fire("session_shutdown"));
	await h.run({ action: "start", command: "sleep 30" });
	const result = await h.run({ action: "stop", id: "bg-1" });
	assert.match(h.text(result), /stopped by the agent/);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(h.sent.length, 0);
});

test("/bg: the user can stop and inspect tasks; a user stop does not wake the agent", { skip: isWindows }, async (t) => {
	const h = harness({ frame: true });
	t.after(() => h.fire("session_shutdown"));
	await h.run({ action: "start", command: "echo serving; sleep 30" });
	assert.deepEqual(contributedFrameMetadata().background, { icon: "⚙", label: "1 bg", role: "accent" });

	const command = h.commands.get("bg");
	assert.deepEqual(
		command.getArgumentCompletions("st").map((item: any) => item.label),
		["stop"],
	);
	assert.deepEqual(
		command.getArgumentCompletions("stop ").map((item: any) => item.label),
		["bg-1", "all"],
	);

	await command.handler("output bg-1", h.ctx);
	assert.equal(h.entries[0].customType, BACKGROUND_OUTPUT_ENTRY);
	assert.match(h.entries[0].data.text, /serving/);
	const rows: string[] = h.entryRenderers
		.get(BACKGROUND_OUTPUT_ENTRY)({ data: h.entries[0].data }, { expanded: false }, h.theme)
		.render(20);
	for (const row of rows) assert.ok(visibleWidth(row) <= 20, row);
	// The user view leaves the agent's unread output alone.
	assert.match(h.text(await h.run({ action: "output", id: "bg-1" })), /serving/);

	await command.handler("stop bg-1", h.ctx);
	await h.until(() => h.sent.length === 1);
	assert.match(h.sent[0].message.content, /stopped by the user/);
	assert.deepEqual(h.sent[0].options, { deliverAs: "steer", triggerTurn: false });
	assert.equal(contributedFrameMetadata().background, undefined);

	await command.handler("bogus", h.ctx);
	assert.match(h.notices.at(-1) ?? "", /Usage: \/bg/);
});

test("session shutdown stops running tasks silently", { skip: isWindows }, async () => {
	const h = harness();
	const result = await h.run({ action: "start", command: "sleep 30" });
	const pid = result.details.task.pid as number;
	await h.fire("session_shutdown");
	await h.until(() => {
		try {
			process.kill(pid, 0);
			return false;
		} catch {
			return true;
		}
	});
	assert.equal(h.sent.length, 0);
});
