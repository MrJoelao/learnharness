import assert from "node:assert/strict";
import { test } from "node:test";
import { trailingLearnerMessage } from "../components/fork-resend.ts";

const image = { type: "image", data: "AAAA", mimeType: "image/png" };

test("a fork ending on a learner message keeps its text and images for the resend", () => {
	const sent = trailingLearnerMessage([
		{ id: "a", role: "assistant", parts: [{ type: "text", text: "hi" }] },
		{ id: "u", role: "user", parts: [{ type: "text", text: "edited" }, image] },
	]);
	assert.deepEqual(sent, { id: "u", text: "edited", images: [{ type: "image", data: "AAAA", mimeType: "image/png" }] });
});

test("a transcript ending on a reply has nothing unsent", () => {
	assert.equal(trailingLearnerMessage([{ id: "u", role: "user", parts: [] }, { id: "a", role: "assistant", parts: [] }]), null);
});
