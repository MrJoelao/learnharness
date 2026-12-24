import { assistantMessage, chatStore, createWorkspace, seedGraph, seedTopics, userMessage, type NodeSeed } from "./common.ts";

const LONG_WORD = "Supercalifragilisticexpialidocious".repeat(4);
const LONG_TITLE = `A very long chat title that keeps going to test truncation in the sidebar and header ${"and more words ".repeat(8)}`.trim();
const LONG_PARAGRAPH = Array.from({ length: 60 }, (_, i) => `Sentence ${i} of an extremely long paragraph that must wrap without breaking the layout.`).join(" ");
const LONG_CODE = `\`\`\`ts\nconst veryLongLine = "${"x".repeat(400)}";\n${Array.from({ length: 80 }, (_, i) => `console.log(${i});`).join("\n")}\n\`\`\``;
const LONG_URL = `https://example.com/${"segment/".repeat(40)}end`;

const chat = chatStore.createChat(LONG_TITLE);
chatStore.saveMessages(chat.id, [
	userMessage("long-user", `${LONG_PARAGRAPH}\n\nUnbroken token: ${LONG_WORD}\n\nLink: ${LONG_URL}`),
	assistantMessage("long-assistant", `${LONG_PARAGRAPH}\n\n${LONG_CODE}\n\n| ${"column ".repeat(20)}|\n| ${"--- | ".repeat(20)}\n| ${"cell ".repeat(40)}|\n\n${LONG_WORD}`),
]);
const other = chatStore.createChat(LONG_WORD);
chatStore.saveMessages(other.id, [userMessage("long-user-2", LONG_WORD)]);

const nodes: NodeSeed[] = Array.from({ length: 12 }, (_, i) => ({
	id: `n_long_${String(i).padStart(2, "0")}`,
	name: `${"Deeply nested graph label ".repeat(4)}${i}`,
	statement: `${LONG_PARAGRAPH.slice(0, 600)}`,
}));
seedGraph(nodes, [{ chatId: chat.id, messageId: "long-assistant" }]);
seedTopics([
	{ id: "tp_long0001", label: `${"A topic name that is far too long for any sidebar row ".repeat(3)}`.trim(), members: nodes.slice(0, 6).map((n) => n.id) },
	{ id: "tp_long0002", label: LONG_WORD, members: nodes.slice(6).map((n) => n.id) },
]);
createWorkspace(1, `${"Workspace with a very long title ".repeat(5)}`.trim());
