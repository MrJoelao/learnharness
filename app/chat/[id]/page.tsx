import { notFound, redirect } from "next/navigation";
import { chatKey } from "@/src/core";
import { stores } from "@/src/server";
import { getChatBoot, isChatArchivedBoot, replacementForBoot } from "@/src/server/boot";
import { SessionSurface } from "../session-surface";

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
	const isArchived = isChatArchivedBoot(id);
	const organization = stores.organizationV2Store.read();
	const courseFolder = !isArchived && organization.folders.find((folder) => {
		if (!folder.course || folder.archivedAt) return false;
		if (chat.kind === "practice") return organization.placements[chatKey(id)]?.folderId === folder.id;
		return folder.course.lessons.some((lesson) => lesson.chatId === id);
	});
	const courseHref = courseFolder
		? `/courses/${encodeURIComponent(courseFolder.id)}${chat.kind === "practice" ? "" : `?lesson=${encodeURIComponent(id)}`}`
		: undefined;
	return <SessionSurface chat={chat} isArchived={isArchived} courseHref={courseHref} prompt={prompt} />;
}
