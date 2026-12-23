import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { projectName, registerTerminalTitle, terminalTitle } from "./terminal-title.ts";

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function harness(t: test.TestContext, options: { mode?: string; env?: Record<string, string> } = {}) {
	const saved = { ...process.env };
	delete process.env.AIO_SUBAGENT_CHILD;
	delete process.env.ORCA_PANE_KEY;
	Object.assign(process.env, options.env);
	t.after(() => { process.env = saved; });

	const handlers = new Map<string, (event: any, ctx: ExtensionContext) => unknown>();
	const state = { name: undefined as string | undefined, stale: false, titles: [] as string[] };
	const pi = {
		on: (event: string, handler: any) => handlers.set(event, handler),
		getSessionName: () => {
			if (state.stale) throw new Error("stale context");
			return state.name;
		},
	} as unknown as ExtensionAPI;
	const ctx = {
		mode: options.mode ?? "tui",
		cwd: "/seeker",
		ui: { setTitle: (title: string) => state.titles.push(title) },
	} as unknown as ExtensionContext;
	registerTerminalTitle(pi, { delaysMs: [0, 5] });
	return { state, handlers, fire: (event: string) => handlers.get(event)?.({ type: event }, ctx) };
}

test("project name uses the repository, then the folder", (t) => {
	const root = mkdtempSync(join(tmpdir(), "aio-title-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, ".git"));
	mkdirSync(join(root, "packages", "tui"), { recursive: true });
	assert.equal(projectName(root), basename(root));
	assert.equal(projectName(join(root, "packages", "tui")), `${basename(root)}/tui`);
	assert.equal(projectName("/nowhere/ops/tui"), "ops/tui");
	assert.equal(projectName("/home/me/notes", "/home/me"), "notes");
	assert.equal(projectName("/home/me", "/home/me"), "~");
	assert.equal(projectName("/"), "/");
});

test("title puts the project before the session name", () => {
	assert.equal(terminalTitle("seeker", "BMAD 3.6 build"), "seeker · BMAD 3.6 build");
	assert.equal(terminalTitle("seeker", undefined), "seeker");
});

test("repaints after start and after a rename", async (t) => {
	const h = harness(t);
	h.fire("session_start");
	assert.deepEqual(h.state.titles, [], "painting waits for Pi's own title write");
	await settle();
	assert.deepEqual(h.state.titles, ["seeker", "seeker"]);
	h.state.name = "Fix login";
	h.fire("session_info_changed");
	await settle();
	assert.equal(h.state.titles.at(-1), "seeker · Fix login");
});

test("shutdown and stale sessions stop repaints", async (t) => {
	const h = harness(t);
	h.fire("session_start");
	h.fire("session_shutdown");
	await settle();
	h.state.stale = true;
	h.fire("agent_start");
	await settle();
	assert.deepEqual(h.state.titles, []);
});

test("headless, subagent, and Orca sessions are left alone", async (t) => {
	const rpc = harness(t, { mode: "rpc" });
	rpc.fire("session_start");
	await settle();
	assert.deepEqual(rpc.state.titles, []);
	assert.equal(harness(t, { env: { AIO_SUBAGENT_CHILD: "1" } }).handlers.size, 0);
	assert.equal(harness(t, { env: { ORCA_PANE_KEY: "pane" } }).handlers.size, 0);
});
