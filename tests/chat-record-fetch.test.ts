import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { fetchChatRecordCoalesced, _resetChatRecordFetchForTest } from "../components/chat-record-fetch.ts";

describe("fetchChatRecordCoalesced", () => {
	const originalFetch = globalThis.fetch;

	afterEach(() => {
		globalThis.fetch = originalFetch;
		_resetChatRecordFetchForTest();
	});

	it("coalesces simultaneous in-flight reads for the same chat into one HTTP call", async () => {
		let calls = 0;
		let release!: () => void;
		const gate = new Promise<void>((r) => { release = r; });
		globalThis.fetch = (async () => {
			calls++;
			await gate;
			return new Response(JSON.stringify({ id: "c1", messages: [] }), { status: 200 });
		}) as unknown as typeof fetch;

		const p1 = fetchChatRecordCoalesced("c1");
		const p2 = fetchChatRecordCoalesced("c1");
		const p3 = fetchChatRecordCoalesced("c1");
		release();
		const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
		assert.equal(calls, 1);
		assert.equal(r1.ok, true);
		assert.equal(r2.text, r1.text);
		assert.equal(r3.text, r1.text);
	});

	it("does not retain stale responses across sequential reads", async () => {
		let calls = 0;
		globalThis.fetch = (async () => {
			calls++;
			return new Response(JSON.stringify({ seq: calls }), { status: 200 });
		}) as unknown as typeof fetch;

		const r1 = await fetchChatRecordCoalesced("c1");
		const r2 = await fetchChatRecordCoalesced("c1");
		assert.equal(calls, 2);
		assert.equal(JSON.parse(r1.text).seq, 1);
		assert.equal(JSON.parse(r2.text).seq, 2);
	});

	it("aborts only the canceled caller without failing other coalesced callers", async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => { release = r; });
		globalThis.fetch = (async () => {
			await gate;
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		}) as unknown as typeof fetch;

		const ac = new AbortController();
		const p1 = fetchChatRecordCoalesced("c1", ac.signal);
		const p2 = fetchChatRecordCoalesced("c1");
		ac.abort();
		await assert.rejects(p1);
		release();
		const r2 = await p2;
		assert.equal(r2.ok, true);
	});
});
