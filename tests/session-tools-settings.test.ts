import assert from "node:assert/strict";
import test from "node:test";
import { _resetSessionToolsLayoutForTest as reset, getSessionToolsLayout as get, readSessionToolsLayout as read, saveSessionToolsLayout as save } from "../components/settings/session-tools-settings.ts";
import { onSettingsSaved } from "../components/settings-signal.ts";
import { DEFAULT_TOOL_LAYOUT, type ToolLayout } from "../src/core/index.ts";

Object.assign(globalThis, { window: new EventTarget() });

const layout = (id: string): ToolLayout => ({ capsule: [id], panel: [], hidden: [] });
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

interface Call { method: string; body?: ToolLayout; answer(body: unknown, status?: number): Promise<void>; drop(): Promise<void> }

/** A server that answers only when told to. */
function server() {
	const calls: Call[] = [];
	globalThis.fetch = (_input, init) => new Promise<Response>((resolve, reject) => {
		calls.push({
			method: init?.method ?? "GET",
			body: init?.body ? JSON.parse(String(init.body)) as ToolLayout : undefined,
			answer: async (body, status = 200) => { resolve(Response.json(body, { status })); await settle(); },
			drop: async () => { reject(new Error("offline")); await settle(); },
		});
	});
	return calls;
}

const found = (saved?: ToolLayout) => ({ readable: true, settings: saved ? { sessionTools: saved } : {} });

async function ready(saved?: ToolLayout) {
	reset();
	const calls = server();
	void read();
	await calls[0]!.answer(found(saved));
	calls.length = 0;
	return calls;
}

test("an absent file or section is the editable default; a saved section is shown", async () => {
	for (const body of [{ readable: true, settings: null }, found()]) {
		reset();
		const calls = server();
		void read();
		assert.equal(get().status, "loading");
		await calls[0]!.answer(body);
		assert.equal(get().status, "ready");
		assert.deepEqual(get().desired, DEFAULT_TOOL_LAYOUT);
	}
	await ready(layout("a"));
	assert.deepEqual(get().desired, layout("a"));
});

test("a failed first read shows the default, saves nothing and recovers on the next read", async () => {
	for (const fail of [(call: Call) => call.drop(), (call: Call) => call.answer({}, 500), (call: Call) => call.answer({ settings: null, readable: false }), (call: Call) => call.answer({ readable: true, settings: 3 })]) {
		reset();
		const calls = server();
		void read();
		await fail(calls[0]!);
		assert.equal(get().status, "failed");
		assert.deepEqual(get().desired, DEFAULT_TOOL_LAYOUT);
		save(layout("x"));
		assert.equal(calls.length, 1, "nothing was written over the real layout");
		assert.deepEqual(get().desired, DEFAULT_TOOL_LAYOUT);
		void read();
		await calls[1]!.answer(found(layout("real")));
		assert.equal(get().status, "ready");
		assert.deepEqual(get().desired, layout("real"));
	}
});

test("a failed reread keeps the last confirmed layout, still editable", async () => {
	const calls = await ready(layout("a"));
	void read();
	await calls[0]!.answer({ settings: null, readable: false });
	assert.equal(get().status, "ready");
	assert.deepEqual(get().desired, layout("a"));
});

test("only the last requested read counts", async () => {
	const calls = await ready(layout("a"));
	void read();
	void read();
	await calls[1]!.answer(found(layout("new")));
	await calls[0]!.answer(found(layout("old")));
	assert.deepEqual(get().desired, layout("new"));
});

test("a read started before a write and answered after it is ignored", async () => {
	const calls = await ready(layout("a"));
	void read();
	save(layout("b"));
	assert.deepEqual(get().desired, layout("b"), "optimistic");
	await calls[1]!.answer(found(layout("b")));
	await calls[0]!.answer(found(layout("a")));
	assert.deepEqual(get().saved, layout("b"));
	assert.deepEqual(get().desired, layout("b"));
});

test("one write at a time, skipping the moves in between; reads wait for the queue", async () => {
	const calls = await ready(layout("a"));
	const sections: string[] = [];
	const off = onSettingsSaved(section => sections.push(section));
	save(layout("b"));
	save(layout("c"));
	save(layout("d"));
	void read();
	assert.deepEqual(calls.map(call => call.method), ["PUT"]);
	await calls[0]!.answer(found(layout("b")));
	assert.deepEqual(get().saved, layout("b"));
	assert.deepEqual(get().desired, layout("d"));
	assert.deepEqual(calls[1]!.body, layout("d"));
	await calls[1]!.answer(found(layout("d")));
	assert.deepEqual(get().saved, layout("d"));
	assert.deepEqual(calls.map(call => call.method), ["PUT", "PUT", "GET"]);
	await calls[2]!.answer(found(layout("d")));
	assert.deepEqual(sections, ["sessionTools", "sessionTools"]);
	off();
});

test("a failed write drops the pending move too, until the next one", async () => {
	for (const fail of [(call: Call) => call.drop(), (call: Call) => call.answer({ error: "no" }, 500)]) {
		const calls = await ready(layout("a"));
		save(layout("b"));
		save(layout("c"));
		await fail(calls[0]!);
		assert.equal(calls.length, 1);
		assert.deepEqual(get().desired, layout("a"));
		assert.equal(get().saveFailed, true);
		assert.equal(get().status, "ready");
		save(layout("d"));
		assert.equal(get().saveFailed, false);
		await calls[1]!.answer(found(layout("d")));
		assert.deepEqual(get().saved, layout("d"));
	}
});

test("two windows: a reread shows the other window's layout, and the last write wins whole", async () => {
	const calls = await ready(layout("a"));
	void read();
	await calls[0]!.answer(found(layout("other window")));
	assert.deepEqual(get().desired, layout("other window"));
	save(layout("mine"));
	assert.deepEqual(calls[1]!.body, layout("mine"));
	await calls[1]!.answer(found(layout("mine")));
	assert.deepEqual(get().saved, layout("mine"));
});
