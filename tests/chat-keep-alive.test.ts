import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeKeptChatProps, type ChatFromSeedProps } from "../components/chat-keep-alive.tsx";

function entry(over: Partial<ChatFromSeedProps> = {}): ChatFromSeedProps {
	return {
		chatId: "chat_1",
		title: "Linear algebra",
		kind: "teach",
		isArchived: false,
		courseHref: undefined,
		initialPrompt: undefined,
		parsedSeed: { messages: [], jobs: [], modelDisplay: {}, turns: [] },
		...over,
	};
}

describe("mergeKeptChatProps", () => {
	it("returns existing entry unchanged when metadata and prompt match", () => {
		const existing = entry({ courseHref: "/courses/c1?lesson=chat_1" });
		const incoming = entry({ courseHref: "/courses/c1?lesson=chat_1" });
		const result = mergeKeptChatProps(existing, incoming);
		assert.equal(result.changed, false);
		assert.equal(result.props, existing);
	});

	it("updates courseHref when a chat joins or leaves a course while preserving parsedSeed", () => {
		const existing = entry();
		const joined = entry({
			courseHref: "/courses/c1?lesson=chat_1",
			parsedSeed: { messages: [], jobs: [], modelDisplay: {}, turns: [] },
		});
		const afterJoin = mergeKeptChatProps(existing, joined);
		assert.equal(afterJoin.changed, true);
		assert.equal(afterJoin.props.courseHref, "/courses/c1?lesson=chat_1");
		assert.equal(afterJoin.props.parsedSeed, existing.parsedSeed);

		const left = entry({ courseHref: undefined });
		const afterLeave = mergeKeptChatProps(afterJoin.props, left);
		assert.equal(afterLeave.changed, true);
		assert.equal(afterLeave.props.courseHref, undefined);
		assert.equal(afterLeave.props.parsedSeed, existing.parsedSeed);
	});

	it("updates isArchived and kind changes", () => {
		const existing = entry();
		const archived = mergeKeptChatProps(existing, entry({ isArchived: true, kind: "practice" }));
		assert.equal(archived.changed, true);
		assert.equal(archived.props.isArchived, true);
		assert.equal(archived.props.kind, "practice");
		assert.equal(archived.props.parsedSeed, existing.parsedSeed);
	});

	it("replaces with incoming entry when initialPrompt changes", () => {
		const existing = entry({ initialPrompt: "old" });
		const incoming = entry({ initialPrompt: "new", courseHref: "/courses/c2" });
		const result = mergeKeptChatProps(existing, incoming);
		assert.equal(result.changed, true);
		assert.equal(result.props, incoming);
	});
});
