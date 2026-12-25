import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchSnapshotResponses, loadActiveSnapshot } from "../components/sidebar/load-snapshot.ts";

function json(body: Promise<unknown> | unknown) {
	return { ok: true, json: () => body } as unknown as Response;
}

describe("loadActiveSnapshot", () => {
	it("applies the snapshot in the continuation that finishes reading the last body", async () => {
		let titles: string[] = [];
		let release!: (body: unknown) => void;
		const chats = new Promise<unknown>(resolve => { release = resolve; });
		const dir = { organization: { folders: [] }, folders: [], items: [{ id: "c1", kind: "teach", title: "Old" }] };
		const loading = loadActiveSnapshot(
			{ dirRes: json(dir), chatsRes: json(chats), archDirRes: null },
			active => { titles = active.items.map(item => (item as { title: string }).title); },
		);
		await Promise.resolve();
		assert.deepEqual(titles, [], "apply must wait for the last body");
		release({ chats: [] });
		// A rename patch queued right behind the response read must land after the snapshot.
		queueMicrotask(() => { titles = titles.map(() => "New"); });
		await loading;
		await new Promise(resolve => setImmediate(resolve));
		assert.deepEqual(titles, ["New"]);
	});
});

describe("fetchSnapshotResponses", () => {
	it("skips /api/directory?archived=true when includeArchived is false", async () => {
		const origFetch = globalThis.fetch;
		const urls: string[] = [];
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			urls.push(String(input));
			return { ok: true, json: async () => ({}) } as unknown as Response;
		}) as typeof fetch;
		try {
			const resWithout = await fetchSnapshotResponses({ includeArchived: false });
			assert.deepEqual(urls, ["/api/directory", "/api/chats"]);
			assert.equal(resWithout.archDirRes, null);

			urls.length = 0;
			const resWith = await fetchSnapshotResponses({ includeArchived: true });
			assert.deepEqual(urls, ["/api/directory", "/api/chats", "/api/directory?archived=true"]);
			assert.ok(resWith.archDirRes !== null);
		} finally {
			globalThis.fetch = origFetch;
		}
	});
});
