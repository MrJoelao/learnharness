import { mock } from "node:test";
import { mergePluginsState } from "../plugin-install.mjs";

mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00.000Z") });
mergePluginsState(process.env.LH_DATA_DIR!, { flashcards: true });
const { chatStore } = await import("../../../src/store/chats.ts");
const { graphStore } = await import("../../../src/store/graph.ts");
const { workspaceStore } = await import("../../../src/store/workspaces.ts");
const { topicOrganizationStore } = await import("../../../src/store/topic-organization.ts");
const { studyStore } = await import("../../../src/store/study.ts");
const { parseWorkspaceId } = await import("../../../src/core/workspaces.ts");

const date = "2026-01-01T00:00:00.000Z";
const chat = chatStore.createChat("Learning about plants");
chatStore.saveMessages(chat.id, [
	{ id: "demo-user", role: "user", content: "How do plants make food?", timestamp: 1767225600000 },
	{ id: "demo-assistant", role: "assistant", content: [{ type: "text", text: "Plants use sunlight to make sugars through photosynthesis." }], timestamp: 1767225600000, api: "openai-completions", provider: "demo", model: "demo", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" },
]);
const provenance = [{ chatId: chat.id, messageId: "demo-assistant" }];
for (const [id, name, statement] of [
	["n_demo_sunlight", "Sunlight", "Plants capture sunlight."],
	["n_demo_photosynthesis", "Photosynthesis", "Plants use sunlight to make sugars."],
] as const) graphStore.appendNode({ id, name, statement, aliases: [], createdAt: date, provenance });
graphStore.appendChain({ id: "arg_demo", premises: ["n_demo_sunlight"], conclusion: "n_demo_photosynthesis", createdAt: date, provenance });
topicOrganizationStore.write({ version: 1, topics: [{ id: "tp_demo0001", label: "Plants", members: ["n_demo_photosynthesis", "n_demo_sunlight"], overriddenAt: null, createdAt: date, updatedAt: date }], unassigned: [], lastAutoRunAt: null });
workspaceStore.create({ version: 1, id: parseWorkspaceId("workspace_00000000-0000-4000-8000-000000000001"), pluginId: "flashcards", modeId: "flashcards", title: "Plant study", createdAt: date, updatedAt: date });
workspaceStore.create({ version: 1, id: parseWorkspaceId("workspace_00000000-0000-4000-8000-000000000002"), pluginId: "uninstalled-plugin", modeId: "uninstalled-mode", title: "Unavailable activity (demo)", createdAt: date, updatedAt: date });
studyStore.appendIntervals([{ v: 1, chatId: chat.id, start: date, end: "2026-01-01T00:10:00.000Z", endReason: "stop" }]);
