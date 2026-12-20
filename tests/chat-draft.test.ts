import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatDraftKey, rawMessageMarkdown, readChatDraft, writeChatDraft } from "../components/chat-draft.ts";

describe("chat drafts and message copy", () => {
	it("saves and restores drafts per chat, then clears an emptied draft", () => {
		const values = new Map<string, string>();
		const storage = {
			getItem: (key: string) => values.get(key) ?? null,
			setItem: (key: string, value: string) => { values.set(key, value); },
			removeItem: (key: string) => { values.delete(key); },
		};
		writeChatDraft(storage, "a", "unsent text");
		writeChatDraft(storage, "b", "other text");
		assert.equal(readChatDraft(storage, "a"), "unsent text");
		assert.equal(readChatDraft(storage, "b"), "other text");
		writeChatDraft(storage, "a", "");
		assert.equal(readChatDraft(storage, "a"), null);
		assert.equal(chatDraftKey("b"), "lh:chat-draft:b");
	});

	it("copies raw text blocks in order separated by blank lines", () => {
		assert.equal(rawMessageMarkdown(["**bold**", "`code`", null, "third"]), "**bold**\n\n`code`\n\nthird");
	});
});
