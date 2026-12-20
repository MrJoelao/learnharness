import assert from "node:assert/strict";
import test from "node:test";
import { chipFadeEdges } from "../components/chat-top-bar.tsx";

test("the chip strip fades only the edges that still hide content", () => {
	assert.deepEqual(chipFadeEdges(0, 300, 300), { start: false, end: false });
	assert.deepEqual(chipFadeEdges(0, 300, 500), { start: false, end: true });
	assert.deepEqual(chipFadeEdges(100, 300, 500), { start: true, end: true });
	assert.deepEqual(chipFadeEdges(200, 300, 500), { start: true, end: false });
});
