import { ChatFromSeed } from "@/components/chat";
import type { ReactNode } from "react";
import { ChatRouteBridge } from "@/components/chat-keep-alive";
import { serializeSessionSeed } from "@/components/session-seed";
import { slotsConfigured } from "@/src/core";
import {
	compactionInFlightBoot,
	firstComposerModelBoot,
	getChatBoot,
	isTurnRunning,
	projectNativePoseMessagesBoot,
	readDispatchJobStatusesBoot,
	readSettingsRecord,
	recoverOrphanedWidgetsBoot,
	turnFailure,
} from "@/src/server/boot";

export function SessionSurface({ chat, isArchived = false, courseHref, prompt, lesson }: {
	chat: NonNullable<ReturnType<typeof getChatBoot>>;
	isArchived?: boolean;
	courseHref?: string;
	prompt?: string;
	lesson?: { goal?: string; activities?: ReactNode };
}) {
	const id = chat.id;
	const record = readSettingsRecord();
	// Opening a chat restarts widget builds orphaned by a server restart.
	if (!isArchived && !chat.pendingStart) {
		recoverOrphanedWidgetsBoot(id, chat.widgets);
	}
	const inFlight = isTurnRunning(chat.id);
	const seedJson = serializeSessionSeed({
		// Same projection and JSON representation as GET /api/chats/[id].
		messages: projectNativePoseMessagesBoot(chat, inFlight),
		jobs: readDispatchJobStatusesBoot(chat.id),
		modelDisplay: firstComposerModelBoot(record?.models, chat.settings),
		turns: chat.turns,
	});
	const Surface = lesson ? ChatFromSeed : ChatRouteBridge;
	return (
		<Surface
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			isArchived={isArchived}
			courseHref={courseHref}
			lesson={lesson}
			sourceDocuments={chat.sourceDocuments}
			pendingStart={chat.pendingStart}
			initialTeachingStyleId={chat.teachingStyle?.id}
			initialTeachingStyle={chat.teachingStyle ? {
				id: chat.teachingStyle.id,
				name: chat.teachingStyle.name,
				...(chat.teachingStyle.requireQuestion !== undefined ? { requireQuestion: chat.teachingStyle.requireQuestion } : {}),
			} : undefined}
			initialReferences={chat.references}
			seedJson={seedJson}
			initialWidgets={chat.widgets}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={inFlight}
			initiallyCompacting={compactionInFlightBoot(chat.id)}
		/>
	);
}
