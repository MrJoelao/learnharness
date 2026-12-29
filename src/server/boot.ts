/**
 * Slim server boot barrel for app/layout.tsx, app/page.tsx, app/chat/[id]/page.tsx,
 * and app/chat/new/page.tsx.
 * Avoids importing the full @/src/server barrel (pi-ai, chokidar, googleapis,
 * plugin-host, stores side-effects) on the critical path to first GET / and
 * first GET /chat/[id] SSR.
 */
import type { ChatSettings } from "../core/contracts/chat.ts";
import type { DispatchJobStatus, WidgetRecord } from "../core/contracts.ts";
import { ANTIGRAVITY_PROVIDER, antigravityPoseErrorId } from "../core/contracts/antigravity.ts";
import type { StoredChatRecord } from "../core/antigravity-resume.ts";
import { isChatArchived } from "../core/chat-organization.ts";
import { nativePoseSources, type LhMessage } from "../core/native-messages.ts";
import { chatKey } from "../core/organization.ts";
import { tryEnterAdmittedWrite } from "../core/restore-gate.ts";
import type { ModelsSettings } from "../core/settings.ts";
import { chatOrganizationStore, organizationV2Store } from "../store/chat-organization.ts";
import { chatStore } from "../store/chats.ts";
import { jobStore } from "../store/jobs.ts";
import { readSettings } from "../store/settings.ts";
import { projectCourseChat } from "./courses.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { nativeTurnFailure, turnFailure } from "./turn-runs.ts";

export { readThemeBoot, type ThemeBoot } from "./theme-boot.ts";
export { isTurnRunning, turnFailure };

export function readSettingsRecord() {
	return readSettings();
}

export function getChatBoot(id: string): StoredChatRecord | null {
	const chat = chatStore.getChat(id);
	return chat && projectCourseChat(chat, organizationV2Store.readSnapshot());
}

export function isChatArchivedBoot(id: string): boolean {
	return isChatArchived(chatOrganizationStore.read(), id);
}

export function replacementForBoot(chatId: string): string | null {
	const org = organizationV2Store.readSnapshot();
	const candidates = chatStore.listChats()
		.filter((chat) => chat.replacesChatId === chatId && !org.placements[chatKey(chat.id)]?.archivedAt);
	const order = (id: string) => org.placements[chatKey(id)]?.order ?? Number.MAX_SAFE_INTEGER;
	candidates.sort((a, b) => order(a.id) - order(b.id) || a.createdAt.localeCompare(b.createdAt));
	return candidates[0]?.id ?? null;
}

export function compactionInFlightBoot(chatId: string): boolean {
	const g = globalThis as typeof globalThis & { __lhCompaction?: { inFlight: Map<string, Promise<void>> } };
	return g.__lhCompaction?.inFlight.has(chatId) ?? false;
}

export function readDispatchJobStatusesBoot(chatId: string): DispatchJobStatus[] {
	return jobStore.listJobs(chatId).map(({ id, kind, toolCallId, status, activity, createdAt, error, plugin }) => ({
		id, kind, toolCallId, status, activity, createdAt, error,
		plugin: plugin ? { label: plugin.label, toolName: plugin.toolName } : undefined,
	}));
}

export function projectNativePoseMessagesBoot(record: StoredChatRecord, busy = isTurnRunning(record.id)): LhMessage[] {
	if (busy) return record.messages;
	const failures = nativeTurnFailure(record.id);
	if (!failures?.length) return record.messages;
	const pending = nativePoseSources(record.messages);
	const latest = record.messages.findLast((message) => message.role === "assistant");
	const live = failures.filter((failure) => failure.pose ? pending.some((pose) => pose.id === failure.messageId) : latest?.id === failure.messageId);
	if (!live.length) return record.messages;
	const terminal = live.flatMap((failure) => {
		const pose = record.messages.find((message) => message.id === failure.messageId);
		if (pose?.role !== "assistant" || pose.provider !== ANTIGRAVITY_PROVIDER || record.messages.some((message) => message.id === antigravityPoseErrorId(pose.id))) return [];
		return [{
			id: antigravityPoseErrorId(pose.id), role: "assistant" as const, content: [], api: pose.api, provider: pose.provider, model: pose.model,
			timestamp: record.messages.at(-1)?.timestamp ?? pose.timestamp, stopReason: "error" as const, errorMessage: failure.errorMessage,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		}];
	});
	return terminal.length ? [...record.messages, ...terminal] : record.messages;
}

/** Restart orphaned widget builds only when the chat actually has a building
 *  widget, avoiding eagerly loading chat-handler / pi-ai on ordinary opens. */
export function recoverOrphanedWidgetsBoot(chatId: string, chatWidgets: Record<string, WidgetRecord> | undefined): void {
	if (!chatWidgets) return;
	let hasBuilding = false;
	for (const w of Object.values(chatWidgets)) {
		if (w.status === "building") { hasBuilding = true; break; }
	}
	if (!hasBuilding) return;
	void import("./chat-handler.ts").then(({ widgets }) => {
		const release = tryEnterAdmittedWrite();
		if (!release) return;
		try {
			widgets.recover(chatId);
		} finally {
			release();
		}
	}).catch((err) => {
		console.error(`[chat ${chatId}] lazy widget recovery failed`, err);
	});
}

/** First-paint picker display without eagerly loading the full pi-ai catalog.
 *  The client model picker hydrates full thinking levels from /api/models. */
export function firstComposerModelBoot(models: ModelsSettings | undefined, session?: ChatSettings) {
	const model = session?.model ?? models?.strong?.model;
	const thinkingLevel = session?.thinkingLevel ?? models?.strong?.thinkingLevel;
	return { model, thinkingLevel, levels: undefined };
}
