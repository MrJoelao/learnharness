import { notFound, redirect } from "next/navigation";
import { ChatFromSeed } from "@/components/chat";
import { serializeSessionSeed } from "@/components/session-seed";
import { isChatArchived, slotsConfigured, tryEnterAdmittedWrite } from "@/src/core";
import { compactionInFlight, firstComposerModel, getChat, isTurnRunning, projectNativePoseMessages, readDispatchJobStatuses, readSettingsRecord, replacementFor, stores, turnFailure, widgets } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ChatPage({
	params,
	searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ prompt?: string }>;
}) {
	const [{ id }, { prompt }] = await Promise.all([params, searchParams]);
	const chat = getChat(id);
	if (!chat) {
		// A preparation chat retired after its split: its learner lands on the replacement.
		const replacement = replacementFor(id);
		if (replacement) redirect(`/chat/${replacement}?replaced=1`);
		notFound();
	}
	// The persistent setup CTA's seed (BYOK, owner 2026-09-22): slotsConfigured
	// over the settings record, server-read — the same gate home/new read. The
	// server's 503 stays the truth; this only decides whether the pill rides.
	const record = readSettingsRecord();
	const isArchived = isChatArchived(stores.chatOrganizationStore.read(), id);
	// Opening a chat restarts widget builds orphaned by a server restart.
	const release = isArchived || chat.pendingStart ? null : tryEnterAdmittedWrite();
	if (release) {
		try {
			widgets.recover(id);
		} finally {
			release();
		}
	}
	const inFlight = isTurnRunning(chat.id);
	const seedJson = serializeSessionSeed({
		// Same projection and JSON representation as GET /api/chats/[id].
		messages: projectNativePoseMessages(chat, inFlight),
		jobs: readDispatchJobStatuses(chat.id),
		modelDisplay: firstComposerModel(record?.models, chat.settings),
	});
	return (
		<ChatFromSeed
			key={chat.id}
			chatId={chat.id}
			title={chat.title}
			kind={chat.kind ?? "teach"}
			isArchived={isArchived}
			sourceDocuments={chat.sourceDocuments}
			pendingStart={chat.pendingStart}
			studyGroupId={chat.studyGroup?.groupId}
			initialReferences={chat.references}
			initialNotes={chat.notes ?? ""}
			seedJson={seedJson}
			initialWidgets={chat.widgets}
			initialError={turnFailure(chat.id)}
			initialConfigured={slotsConfigured(record?.models)}
			initialPrompt={prompt}
			// A teacher turn that outlived its client: the remounted view must
			// attach (busy shimmer + poll), never resurrect the stale record.
			initiallyInFlight={inFlight}
			initiallyCompacting={compactionInFlight(chat.id)}
		/>
	);
}
