import { mock } from "node:test";
import { mergePluginsState } from "../plugin-install.mjs";

// Freeze the clock before the stores load so seeded records are reproducible; `tick` spreads chat recency.
mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00.000Z") });
export const tick = (ms: number): void => mock.timers.tick(ms);

const { chatStore } = await import("../../../src/store/chats.ts");
const { graphStore } = await import("../../../src/store/graph.ts");
const { workspaceStore } = await import("../../../src/store/workspaces.ts");
const { topicOrganizationStore } = await import("../../../src/store/topic-organization.ts");
const { parseWorkspaceId } = await import("../../../src/core/workspaces.ts");
export { chatStore, graphStore, workspaceStore, topicOrganizationStore };

export const DATE = "2026-01-01T00:00:00.000Z";
export function enableFlashcards(): void {
	mergePluginsState(process.env.LH_DATA_DIR!, { flashcards: true });
}
const ZERO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

export function userMessage(id: string, text: string) {
	return { id, role: "user" as const, content: text, timestamp: Date.now() };
}
export function assistantMessage(id: string, text: string) {
	return { id, role: "assistant" as const, content: [{ type: "text" as const, text }], timestamp: Date.now(), api: "openai-completions", provider: "demo", model: "demo", usage: ZERO_USAGE, stopReason: "stop" as const };
}

export function createWorkspace(n: number, title: string): void {
	const id = parseWorkspaceId(`workspace_00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
	workspaceStore.create({ version: 1, id, pluginId: "flashcards", modeId: "flashcards", title, createdAt: DATE, updatedAt: DATE });
}

export interface NodeSeed { id: string; name: string; statement: string }
/** Append nodes (provenance: the given chat message), then one chain per consecutive pair. */
export function seedGraph(nodes: NodeSeed[], provenance: { chatId: string; messageId: string }[]): void {
	for (const n of nodes) graphStore.appendNode({ ...n, aliases: [], createdAt: DATE, provenance });
	for (let i = 1; i < nodes.length; i += 3) {
		graphStore.appendChain({ id: `arg_seed_${i}`, premises: [nodes[i - 1]!.id], conclusion: nodes[i]!.id, createdAt: DATE, provenance });
	}
}

export function seedTopics(topics: { id: string; label: string; members: string[] }[]): void {
	topicOrganizationStore.write({ version: 1, topics: topics.map((t) => ({ ...t, members: [...t.members].sort(), overriddenAt: null, createdAt: DATE, updatedAt: DATE })), unassigned: [], lastAutoRunAt: null });
}
