import { notFound, redirect } from "next/navigation";
import { ChatRouteBridge } from "@/components/chat-keep-alive";
import { serializeSessionSeed } from "@/components/session-seed";
import { slotsConfigured } from "@/src/core";
import {
	compactionInFlightBoot,
	firstComposerModelBoot,
	getChatBoot,
	isChatArchivedBoot,
	isTurnRunning,
	projectNativePoseMessagesBoot,
	readDispatchJobStatusesBoot,
	readSettingsRecord,
	recoverOrphanedWidgetsBoot,
	replacementForBoot,
	turnFailure,
} from "@/src/server/boot";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const chat = getChatBoot(id);
	if (!chat) {
		// A preparation chat retired after its split: its learner lands on the replacement.
		const replacement = replacementForBoot(id);
		if (replacement) redirect(`/chat/${replacement}?replaced=1`);
		notFound();
	}
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	const isArchived = isChatArchivedBoot(id);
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
	return (
		<ChatRouteBridge
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			isArchived={isArchived}
			sourceDocuments={chat.sourceDocuments}
			pendingStart={chat.pendingStart}
			studyGroupId={chat.studyGroup?.groupId}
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
