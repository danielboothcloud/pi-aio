import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { type HostProcess, resolveHostCommand } from "./host.ts";

const FALLBACK = { command: "pi", args: [] };
let root: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "aio-host-")));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function file(path: string, content = ""): string {
	const target = join(root, path);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, content);
	return target;
}

function host(overrides: Partial<HostProcess>): HostProcess {
	return { env: { AI_AGENT: "pi" }, argv: [], execPath: process.execPath, execArgv: [], ...overrides };
}

function piPackage(): void {
	file("pkg/package.json", JSON.stringify({ name: "some-pi-fork", piConfig: { configDir: ".pi" } }));
	file("pkg/dist/package.json", JSON.stringify({ type: "module" }));
}

test("a compiled build (Pi-Bolt, Pi binary) starts itself without its virtual entry", () => {
	const execPath = file("pi-bolt/pi-bin");
	for (const entry of ["/$bunfs/root/pi", "B:\\~BUN\\root\\pi.exe"])
		assert.deepEqual(resolveHostCommand(host({ execPath, argv: ["bun", entry, "-ne"] })), { command: execPath, args: [] });
});

test("an npm install starts its runtime with the real CLI script", () => {
	piPackage();
	const cli = file("pkg/dist/cli.js");
	const bin = join(root, "pi");
	symlinkSync(cli, bin);
	assert.deepEqual(resolveHostCommand(host({ argv: ["node", bin, "-c"] })), { command: process.execPath, args: [cli] });
});

test("an RPC entry point starts the normal CLI beside it", () => {
	piPackage();
	const cli = file("pkg/dist/cli.js");
	const rpc = file("pkg/dist/rpc-entry.js");
	assert.deepEqual(resolveHostCommand(host({ argv: ["node", rpc] })).args, [cli]);
});

test("loader flags are kept and debugger flags are dropped", () => {
	piPackage();
	const cli = file("pkg/src/cli.ts");
	const execArgv = ["--import", "tsx", "--inspect-brk=9229"];
	assert.deepEqual(resolveHostCommand(host({ argv: ["node", cli], execArgv })).args, ["--import", "tsx", cli]);
});

test("PiG children use the pig binary, not the helper process", () => {
	const env = { AI_AGENT: "pig", PIG_HARNESS_BINARY: "/go/bin/pig" };
	assert.deepEqual(resolveHostCommand(host({ env, argv: ["node", "/helper.mjs"] })), { command: "/go/bin/pig", args: [] });
	// Real Pi resets AI_AGENT, so an inherited PIG_HARNESS_BINARY is ignored.
	const execPath = file("pi-bin");
	assert.equal(resolveHostCommand(host({ env: { ...env, AI_AGENT: "pi" }, execPath, argv: ["bun", "/$bunfs/root/pi"] })).command, execPath);
});

test("an explicit binary wins over every host", () => {
	const env = { AI_AGENT: "pig", PIG_HARNESS_BINARY: "/go/bin/pig", AIO_SUBAGENT_PI_BINARY: " /opt/pi " };
	assert.deepEqual(resolveHostCommand(host({ env, argv: ["bun", "/$bunfs/root/pi"] })), { command: "/opt/pi", args: [] });
});

test("hosts that cannot be started again fall back to pi on PATH", () => {
	file("app/package.json", JSON.stringify({ name: "sdk-app" }));
	const app = file("app/main.js");
	assert.deepEqual(resolveHostCommand(host({ argv: ["node", app] })), FALLBACK);
	assert.deepEqual(resolveHostCommand(host({ argv: ["node", join(root, "removed.js")] })), FALLBACK);
	assert.deepEqual(resolveHostCommand(host({ argv: ["bun", "/$bunfs/root/pi"], execPath: join(root, "removed") })), FALLBACK);
	assert.deepEqual(resolveHostCommand(host({ argv: ["node"] })), FALLBACK);
});
