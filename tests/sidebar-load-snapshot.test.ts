import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadActiveSnapshot } from "../components/sidebar/load-snapshot.ts";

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
