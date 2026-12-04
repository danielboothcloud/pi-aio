import assert from "node:assert/strict";
import test from "node:test";

import { BackgroundManager, cleanOutput, type BackgroundTask, type ManagerOptions, tailText } from "./manager.ts";

const isWindows = process.platform === "win32";

function makeManager(options: Partial<ManagerOptions> = {}) {
	const finished: BackgroundTask[] = [];
	const finishWaiters = new Map<string, () => void>();
	const manager = new BackgroundManager({
		resolveShell: () => ({ shell: "/bin/sh", args: ["-c"] }),
		onFinish: (task) => {
			finished.push(task);
			finishWaiters.get(task.id)?.();
		},
		killGraceMs: 500,
		exitDrainMs: 100,
		...options,
	});
	const finishedTask = (id: string) =>
		new Promise<BackgroundTask>((resolve) => {
			const done = finished.find((task) => task.id === id);
			if (done) return resolve(done);
			finishWaiters.set(id, () => resolve(finished.find((task) => task.id === id)!));
		});
	test.after(() => manager.dispose());
	return { manager, finished, finishedTask };
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

test("cleanOutput strips ANSI codes and keeps the last carriage-return frame", () => {
	assert.equal(cleanOutput("\x1b[32mok\x1b[0m\r\n10%\r50%\r100%\ndone"), "ok\n100%\ndone");
});

test("tailText keeps the last lines and reports the cut", () => {
	assert.deepEqual(tailText("a\nb\nc\nd\n", 2, 100), { text: "c\nd", cutLines: 2 });
	assert.deepEqual(tailText("", 2, 100), { text: "", cutLines: 0 });
	assert.equal(tailText("aaaa\nbbbb\ncccc", 10, 6).text, "cccc");
});

test("a finished task reports its exit code and output once per read", { skip: isWindows }, async () => {
	const { manager, finishedTask } = makeManager();
	const started = manager.start("echo hello; echo oops >&2; exit 3", process.cwd());
	assert.equal(started.state, "running");
	assert.equal(started.id, "bg-1");
	const task = await finishedTask(started.id);
	assert.equal(task.state, "exited");
	assert.equal(task.exitCode, 3);
	const first = manager.readNew(started.id);
	assert.match(first.text, /hello/);
	assert.match(first.text, /oops/);
	assert.equal(manager.readNew(started.id).text, "");
	assert.match(manager.readAll(started.id).text, /hello/);
	assert.equal(manager.runningCount(), 0);
});

test("stop kills the whole process group, including grandchildren", { skip: isWindows }, async () => {
	const { manager } = makeManager();
	const task = manager.start("sleep 30 & echo $!; wait", process.cwd());
	let grandchild = 0;
	for (let i = 0; i < 50 && !grandchild; i++) {
		await new Promise((resolve) => setTimeout(resolve, 20));
		grandchild = Number(manager.readAll(task.id).text.trim());
	}
	assert.ok(grandchild > 0, "grandchild pid printed");
	assert.equal(alive(grandchild), true);
	const stopped = await manager.stop(task.id, "agent");
	assert.equal(stopped.state, "stopped");
	assert.equal(stopped.stoppedBy, "agent");
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(alive(grandchild), false, "grandchild is killed with the group");
	// Stopping a finished task is a no-op.
	assert.equal((await manager.stop(task.id, "user")).stoppedBy, "agent");
});

test("timeout stops the task with reason timeout", { skip: isWindows }, async () => {
	const { manager, finishedTask } = makeManager();
	const task = manager.start("sleep 30", process.cwd(), { timeoutSeconds: 0.1 });
	const done = await finishedTask(task.id);
	assert.equal(done.state, "stopped");
	assert.equal(done.stoppedBy, "timeout");
	assert.throws(() => manager.start("true", process.cwd(), { timeoutSeconds: 0 }), /Invalid timeout/);
});

test("the output buffer is bounded and reports dropped characters", { skip: isWindows }, async () => {
	const { manager, finishedTask } = makeManager({ maxBufferChars: 100 });
	const task = manager.start("i=0; while [ $i -lt 50 ]; do echo line-$i; i=$((i+1)); done", process.cwd());
	await finishedTask(task.id);
	const read = manager.readNew(task.id);
	assert.ok(read.droppedChars > 0);
	assert.ok(read.text.length <= 100);
	assert.match(read.text, /line-49/);
});

test("limits: running tasks are capped and old finished tasks are pruned", { skip: isWindows }, async () => {
	const { manager, finishedTask } = makeManager({ maxRunning: 1, maxKeptFinished: 1 });
	const first = manager.start("sleep 30", process.cwd());
	assert.throws(() => manager.start("sleep 30", process.cwd()), /already running/);
	await manager.stop(first.id, "agent");
	const second = manager.start("true", process.cwd());
	await finishedTask(second.id);
	assert.deepEqual(
		manager.list().map((task) => task.id),
		[second.id],
	);
	assert.throws(() => manager.readNew(first.id), /No background task "bg-1"/);
	assert.throws(() => manager.start("  ", process.cwd()), /empty/);
});

test("a missing working directory fails the task instead of throwing", { skip: isWindows }, async () => {
	const { manager, finishedTask } = makeManager();
	const task = manager.start("true", "/definitely/not/here");
	const done = await finishedTask(task.id);
	assert.equal(done.state, "failed");
	assert.ok(done.error);
});
